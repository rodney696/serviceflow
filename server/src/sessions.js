import { createHash, randomBytes } from "node:crypto";
import { pool, query } from "./db.js";
import { signToken } from "./auth.js";

const COOKIE_NAME="sf_refresh";
const SESSION_DAYS=30;
const EXPIRED_SESSION_CLEANUP_INTERVAL_MS=60*60*1000;
let lastExpiredSessionCleanupAt=0;

export function createRefreshToken(){
  return randomBytes(32).toString("base64url");
}

export function hashRefreshToken(token){
  return createHash("sha256").update(token).digest("hex");
}

export function readRefreshCookie(req){
  const header=req.headers.cookie||"";
  for(const part of header.split(";")){
    const separator=part.indexOf("=");
    if(separator<0)continue;
    if(part.slice(0,separator).trim()===COOKIE_NAME){try{return decodeURIComponent(part.slice(separator+1).trim());}catch{return "";}}
  }
  return "";
}

export function setRefreshCookie(res,token){
  res.cookie(COOKIE_NAME,token,{
    httpOnly:true,
    secure:process.env.NODE_ENV==="production",
    sameSite:"lax",
    path:"/api/auth",
    maxAge:SESSION_DAYS*24*60*60*1000
  });
}

export function clearRefreshCookie(res){
  res.clearCookie(COOKIE_NAME,{
    httpOnly:true,
    secure:process.env.NODE_ENV==="production",
    sameSite:"lax",
    path:"/api/auth"
  });
}

// Expired refresh tokens can no longer be used, so their rows are not needed
// for replay detection. Keep unexpired rotated/revoked rows until their expiry.
export async function cleanupExpiredRefreshSessions(queryFn=query){
  const result=await queryFn(
    `WITH expired AS (
       SELECT id FROM refresh_sessions
       WHERE expires_at<=now()
       ORDER BY expires_at
       LIMIT 500
     )
     DELETE FROM refresh_sessions s
     USING expired
     WHERE s.id=expired.id
     RETURNING s.id`
  );
  return result.rowCount??result.rows?.length??0;
}

export async function cleanupExpiredRefreshSessionsIfDue(queryFn=query,now=Date.now()){
  if(now-lastExpiredSessionCleanupAt<EXPIRED_SESSION_CLEANUP_INTERVAL_MS)return 0;
  lastExpiredSessionCleanupAt=now;
  try{
    return await cleanupExpiredRefreshSessions(queryFn);
  }catch(error){
    lastExpiredSessionCleanupAt=0;
    throw error;
  }
}

export async function issueSession(user,membership,res,queryFn=query){
  const token=createRefreshToken();
  await queryFn(
    `INSERT INTO refresh_sessions(user_id,organization_id,token_hash,session_version,expires_at)
     VALUES($1,$2,$3,$4,now()+make_interval(days => $5))`,
    [user.id,membership.organization_id,hashRefreshToken(token),Number(membership.session_version??0),SESSION_DAYS]
  );
  setRefreshCookie(res,token);
  return signToken(user,membership);
}

export async function rotateRefreshSession(presentedToken,res){
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const found=await client.query(
      `SELECT s.id,s.user_id,s.organization_id,s.session_version,s.created_at,s.expires_at,s.revoked_at,s.rotated_at,s.family_id,
              u.username,u.email,u.full_name,u.password_changed_at,u.is_active,
              m.role,m.permissions,m.session_version AS current_session_version,m.is_active AS membership_active
       FROM refresh_sessions s
       JOIN users u ON u.id=s.user_id
       JOIN memberships m ON m.user_id=s.user_id AND m.organization_id=s.organization_id
       WHERE s.token_hash=$1 FOR UPDATE OF s`,
      [hashRefreshToken(presentedToken)]
    );
    if(!found.rowCount){
      await client.query("ROLLBACK");
      clearRefreshCookie(res);
      return null;
    }
    const session=found.rows[0];
    if(session.revoked_at){
      await client.query("ROLLBACK");
      if(session.rotated_at)return {rotated:true};
      clearRefreshCookie(res);
      return null;
    }
    if(new Date(session.expires_at).getTime()<=Date.now()||!session.is_active||!session.membership_active||
       Number(session.session_version)!==Number(session.current_session_version)){
      await client.query("UPDATE refresh_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE family_id=$1",[session.family_id]);
      await client.query("COMMIT");
      clearRefreshCookie(res);
      return null;
    }
    if(session.password_changed_at&&new Date(session.created_at)<new Date(session.password_changed_at)){
      await client.query("UPDATE refresh_sessions SET revoked_at=now() WHERE family_id=$1",[session.family_id]);
      await client.query("COMMIT");
      clearRefreshCookie(res);
      return null;
    }
    const nextToken=createRefreshToken();
    await client.query("UPDATE refresh_sessions SET revoked_at=now(),rotated_at=now(),last_used_at=now() WHERE id=$1",[session.id]);
    await client.query(
      `INSERT INTO refresh_sessions(user_id,organization_id,family_id,token_hash,session_version,expires_at)
       VALUES($1,$2,$3,$4,$5,now()+make_interval(days => $6))`,
      [session.user_id,session.organization_id,session.family_id,hashRefreshToken(nextToken),Number(session.current_session_version),SESSION_DAYS]
    );
    await client.query("COMMIT");
    setRefreshCookie(res,nextToken);
    await cleanupExpiredRefreshSessionsIfDue().catch(error=>{
      console.warn("Expired refresh-session cleanup failed:",error.message);
    });
    const user={id:session.user_id};
    const membership={organization_id:session.organization_id,role:session.role,session_version:session.current_session_version};
    return {token:signToken(user,membership)};
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{client.release();}
}

export async function revokeRefreshSession(token){
  if(!token)return;
  await query("UPDATE refresh_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE token_hash=$1",[hashRefreshToken(token)]);
}
