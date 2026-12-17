import { Router } from "express";
import { z } from "zod";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { normalizeStorageUuid, resolveCustomerArchivePath, resolveDocumentStoragePath, resolveObjectStorageDirectory, resolveStoredDocumentPath } from "./storage-paths.js";
import { pool, query } from "./db.js";
import { requireAuth, requirePermission } from "./auth.js";

const router = Router();
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const contractSchema = z.object({
  customerId: z.string().uuid(),
  contractNumber: z.string().trim().min(1).max(120),
  startDate: dateSchema,
  endDate: dateSchema,
  status: z.enum(["draft","active","terminated","renewed"]).optional(),
  notes: z.string().max(10000).optional().nullable(),
  objectIds: z.array(z.string().uuid()).max(500).default([])
}).refine(value => value.endDate >= value.startDate, { message: "Дата окончания не может быть раньше даты начала" });


router.get("/settings/retention", requireAuth, requirePermission("retention.view"), async (req,res) => {
  await query("INSERT INTO organization_settings(organization_id) VALUES($1) ON CONFLICT(organization_id) DO NOTHING",[req.user.organization_id]);
  const result=await query(
    "SELECT contract_retention_years,contract_auto_purge_enabled,backup_retention_count,backup_retention_days,trash_retention_days FROM organization_settings WHERE organization_id=$1",
    [req.user.organization_id]
  );
  res.json(result.rows[0]);
});

router.patch("/settings/retention", requireAuth, requirePermission("settings.manage"), async (req,res) => {
  const parsed=z.object({
    contractAutoPurgeEnabled:z.boolean(),
    backupRetentionCount:z.number().int().min(1).max(100),
    backupRetentionDays:z.number().int().min(1).max(365),
    trashRetentionDays:z.number().int().min(1).max(3650)
  }).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте параметры хранения"});
  const result=await query(
    `UPDATE organization_settings SET contract_auto_purge_enabled=$1,backup_retention_count=$2,backup_retention_days=$3,trash_retention_days=$4,updated_at=now()
     WHERE organization_id=$5
     RETURNING contract_retention_years,contract_auto_purge_enabled,backup_retention_count,backup_retention_days,trash_retention_days`,
    [parsed.data.contractAutoPurgeEnabled,parsed.data.backupRetentionCount,parsed.data.backupRetentionDays,parsed.data.trashRetentionDays,req.user.organization_id]
  );
  await query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'retention.settings_updated','organization',$1,$3)",
    [req.user.organization_id,req.user.id,JSON.stringify(result.rows[0])]);
  res.json(result.rows[0]);
});


async function readStorageStats(organizationId){
  const stat=await fs.statfs(uploadRoot);
  const blockSize=Number(stat.bsize);
  const totalBytes=Number(stat.blocks)*blockSize;
  const availableBytes=Number(stat.bavail)*blockSize;
  const usedBytes=Math.max(0,totalBytes-availableBytes);
  const [database,documents,exports]=await Promise.all([
    query("SELECT pg_database_size(current_database())::bigint AS bytes"),
    query("SELECT COALESCE(sum(file_size),0)::bigint AS bytes FROM object_documents WHERE organization_id=$1",[organizationId]),
    query("SELECT COALESCE(sum(size_bytes),0)::bigint AS bytes FROM customer_exports WHERE organization_id=$1 AND expires_at>now()",[organizationId])
  ]);
  return {
    totalBytes,availableBytes,usedBytes,
    usedPercent:totalBytes>0?Math.round(usedBytes/totalBytes*100):0,
    databaseBytes:Number(database.rows[0].bytes||0),
    documentsBytes:Number(documents.rows[0].bytes||0),
    customerExportsBytes:Number(exports.rows[0].bytes||0),
    measuredAt:new Date().toISOString()
  };
}

router.get("/settings/storage", requireAuth, requirePermission("settings.manage"), async (req,res) => {
  res.json(await readStorageStats(req.user.organization_id));
});

router.get("/contracts", requireAuth, requirePermission("contracts.view"), async (req,res) => {
  const result = await query(
    `SELECT c.id,c.customer_id,c.contract_number,c.start_date,c.end_date,c.terminated_at,c.status,c.notes,c.created_at,c.updated_at,
      cu.name AS customer_name,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',o.id,'name',o.name,'address',o.address) ORDER BY o.name)
        FROM contract_objects co JOIN objects o ON o.id=co.object_id AND o.organization_id=co.organization_id
        WHERE co.organization_id=c.organization_id AND co.contract_id=c.id),'[]'::jsonb) AS objects,
      CASE
        WHEN c.status='draft' OR c.start_date>CURRENT_DATE THEN 'pending'
        WHEN c.status='terminated' THEN 'terminated'
        WHEN c.status='renewed' THEN 'renewed'
        WHEN c.end_date<CURRENT_DATE THEN 'ended'
        WHEN c.end_date<=CURRENT_DATE+30 THEN 'ending'
        ELSE 'active'
      END AS calculated_status
     FROM contracts c JOIN customers cu ON cu.id=c.customer_id AND cu.organization_id=c.organization_id AND cu.deleted_at IS NULL
     WHERE c.organization_id=$1
     ORDER BY c.end_date,c.contract_number`,
    [req.user.organization_id]
  );
  res.json({items:result.rows});
});

router.post("/contracts", requireAuth, requirePermission("contracts.manage"), async (req,res) => {
  const parsed=contractSchema.safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте реквизиты и сроки договора"});
  const value=parsed.data;
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const customer=await client.query(
      "SELECT id FROM customers WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL FOR UPDATE",
      [value.customerId,req.user.organization_id]
    );
    if(!customer.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Контрагент не найден"});}
    if(value.objectIds.length){
      const objects=await client.query(
        "SELECT id FROM objects WHERE organization_id=$1 AND customer_id=$2 AND id=ANY($3::uuid[]) AND is_archived=false AND deleted_at IS NULL",
        [req.user.organization_id,value.customerId,[...new Set(value.objectIds)]]
      );
      if(objects.rowCount!==new Set(value.objectIds).size){
        await client.query("ROLLBACK");return res.status(400).json({error:"Выбраны объекты, которые не относятся к этому контрагенту"});
      }
    }
    const inserted=await client.query(
      `INSERT INTO contracts(organization_id,customer_id,contract_number,start_date,end_date,status,notes,created_by,updated_by)
       VALUES($1,$2,$3,$4::date,$5::date,$6,$7,$8,$8)
       RETURNING id,customer_id,contract_number,start_date,end_date,terminated_at,status,notes,created_at,updated_at`,
      [req.user.organization_id,value.customerId,value.contractNumber,value.startDate,value.endDate,value.status||"active",value.notes||null,req.user.id]
    );
    if(value.objectIds.length){
      await client.query(
        "INSERT INTO contract_objects(organization_id,contract_id,object_id) SELECT $1,$2,x FROM unnest($3::uuid[]) x",
        [req.user.organization_id,inserted.rows[0].id,[...new Set(value.objectIds)]]
      );
    }
    await client.query(
      `INSERT INTO customer_retention(organization_id,customer_id,status)
       VALUES($1,$2,'active') ON CONFLICT(organization_id,customer_id)
       DO UPDATE SET status='active',retention_started_at=NULL,retention_until=NULL,archived_at=NULL,purge_due_at=NULL,updated_at=now()`,
      [req.user.organization_id,value.customerId]
    );
    await client.query("UPDATE customers SET is_archived=false,updated_at=now() WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL",[value.customerId,req.user.organization_id]);
    await client.query(
      "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'contract.created','contract',$3,$4)",
      [req.user.organization_id,req.user.id,inserted.rows[0].id,JSON.stringify({contractNumber:value.contractNumber,customerId:value.customerId,objectIds:value.objectIds})]
    );
    await client.query("COMMIT");
    res.status(201).json(inserted.rows[0]);
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    if(error.code==="23505")return res.status(409).json({error:"Договор с таким номером уже существует у этого контрагента"});
    throw error;
  }finally{client.release();}
});

router.patch("/contracts/:id", requireAuth, requirePermission("contracts.manage"), async (req,res) => {
  const parsed=contractSchema.safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте реквизиты и сроки договора"});
  const value=parsed.data;
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const existing=await client.query(
      "SELECT id,customer_id,status FROM contracts WHERE id=$1 AND organization_id=$2",
      [req.params.id,req.user.organization_id]
    );
    if(!existing.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Договор не найден"});}
    const customerLock=await client.query("SELECT id FROM customers WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL FOR UPDATE",[existing.rows[0].customer_id,req.user.organization_id]);
    if(!customerLock.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Контрагент не найден"});}
    if(existing.rows[0].customer_id!==value.customerId){
      await client.query("ROLLBACK");return res.status(400).json({error:"Нельзя перенести договор к другому контрагенту. Создайте новый договор."});
    }
    if(value.objectIds.length){
      const objects=await client.query(
        "SELECT id FROM objects WHERE organization_id=$1 AND customer_id=$2 AND id=ANY($3::uuid[]) AND is_archived=false AND deleted_at IS NULL",
        [req.user.organization_id,value.customerId,[...new Set(value.objectIds)]]
      );
      if(objects.rowCount!==new Set(value.objectIds).size){
        await client.query("ROLLBACK");return res.status(400).json({error:"Выбраны объекты, которые не относятся к этому контрагенту"});
      }
    }
    const updated=await client.query(
      `UPDATE contracts SET contract_number=$1,start_date=$2::date,end_date=$3::date,status=$4,notes=$5,updated_by=$6,updated_at=now()
       WHERE id=$7 AND organization_id=$8
       RETURNING id,customer_id,contract_number,start_date,end_date,terminated_at,status,notes,created_at,updated_at`,
      [value.contractNumber,value.startDate,value.endDate,value.status||existing.rows[0].status,value.notes||null,req.user.id,req.params.id,req.user.organization_id]
    );
    await client.query("DELETE FROM contract_objects WHERE organization_id=$1 AND contract_id=$2",[req.user.organization_id,req.params.id]);
    if(value.objectIds.length)await client.query(
      "INSERT INTO contract_objects(organization_id,contract_id,object_id) SELECT $1,$2,x FROM unnest($3::uuid[]) x",
      [req.user.organization_id,req.params.id,[...new Set(value.objectIds)]]
    );
    const nextStatus=value.status||existing.rows[0].status;
    if(nextStatus==="active"||nextStatus==="draft"){
      await client.query("UPDATE customers SET is_archived=false,updated_at=now() WHERE id=$1 AND organization_id=$2",[value.customerId,req.user.organization_id]);
      await client.query("UPDATE customer_retention SET status='active',retention_started_at=NULL,retention_until=NULL,purge_due_at=NULL,updated_at=now() WHERE organization_id=$1 AND customer_id=$2",
        [req.user.organization_id,value.customerId]);
    }
    await client.query(
      "INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'contract.updated','contract',$3,$4)",
      [req.user.organization_id,req.user.id,req.params.id,JSON.stringify({contractNumber:value.contractNumber,startDate:value.startDate,endDate:value.endDate,objectIds:value.objectIds})]
    );
    await client.query("COMMIT");
    res.json(updated.rows[0]);
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    if(error.code==="23505")return res.status(409).json({error:"Договор с таким номером уже существует у этого контрагента"});
    throw error;
  }finally{client.release();}
});

router.post("/contracts/:id/terminate", requireAuth, requirePermission("contracts.manage"), async (req,res) => {
  const parsed=z.object({terminatedAt:dateSchema.optional(),reason:z.string().trim().max(2000).optional()}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Проверьте дату и причину расторжения"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const contract=await client.query("SELECT id,customer_id FROM contracts WHERE id=$1 AND organization_id=$2 AND status<>'draft'",[req.params.id,req.user.organization_id]);
    if(!contract.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Договор не найден или ещё не вступил в силу"});}
    const customer=await client.query("SELECT id FROM customers WHERE id=$1 AND organization_id=$2 FOR UPDATE",[contract.rows[0].customer_id,req.user.organization_id]);
    if(!customer.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Контрагент не найден"});}
    const result=await client.query(
      "UPDATE contracts SET status='terminated',terminated_at=COALESCE($1::date,CURRENT_DATE),notes=CASE WHEN $2::text IS NULL OR $2='' THEN notes ELSE concat_ws(E'\\n',notes,$2) END,updated_by=$3,updated_at=now() WHERE id=$4 AND organization_id=$5 RETURNING id,customer_id,contract_number,terminated_at",
      [parsed.data.terminatedAt||null,parsed.data.reason||null,req.user.id,req.params.id,req.user.organization_id]
    );
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'contract.terminated','contract',$3,$4)",
      [req.user.organization_id,req.user.id,result.rows[0].id,JSON.stringify({terminatedAt:result.rows[0].terminated_at,reason:parsed.data.reason||null})]);
    await client.query("COMMIT");
    res.json(result.rows[0]);
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});


router.get("/retention/customers/:id/export", requireAuth, requirePermission("retention.view"), async (req,res) => {
  const customerId=normalizeStorageUuid(req.params.id);
  const organizationId=normalizeStorageUuid(req.user.organization_id);
  const archive=await createCustomerExport({organizationId,customerId,actorId:req.user.id});
  const safeArchivePath=resolveCustomerArchivePath(uploadRoot,path.relative(uploadRoot,archive.archivePath));
  res.download(safeArchivePath,"ServiceFlow-"+archive.customer_name.replace(/[^A-Za-z0-9._-]/g,"_")+"-archive.tar.gz");
});

router.get("/retention/exports", requireAuth, requirePermission("retention.view"), async (req,res) => {
  const result=await query(
    "SELECT id,customer_id,customer_name,sha256,size_bytes,created_at,expires_at FROM customer_exports WHERE organization_id=$1 AND expires_at>now() ORDER BY created_at DESC LIMIT 100",
    [req.user.organization_id]
  );
  res.json({items:result.rows});
});

router.get("/retention/exports/:id/download", requireAuth, requirePermission("retention.view"), async (req,res) => {
  const result=await query("SELECT customer_name,archive_path,expires_at FROM customer_exports WHERE id=$1 AND organization_id=$2 AND expires_at>now()",
    [req.params.id,req.user.organization_id]);
  if(!result.rowCount)return res.status(404).json({error:"Архив не найден или срок его хранения истёк"});
  let absolute;
  try{absolute=resolveCustomerArchivePath(uploadRoot,result.rows[0].archive_path);}
  catch{return res.status(400).json({error:"Некорректный путь архива"});}
  if(!isInside(uploadRoot,absolute))return res.status(400).json({error:"Некорректный путь архива"});
  const realRoot=await fs.realpath(uploadRoot);
  const realArchive=await fs.realpath(absolute).catch(()=>null);
  if(!realArchive||!isInside(realRoot,realArchive))return res.status(404).json({error:"Файл архива недоступен"});
  const stat=await fs.lstat(absolute).catch(()=>null);
  if(!stat?.isFile()||stat.isSymbolicLink())return res.status(404).json({error:"Файл архива недоступен"});
  res.download(absolute,"ServiceFlow-customer-archive.tar.gz");
});


router.get("/trash", requireAuth, requirePermission("trash.view"), async (req,res) => {
  const result=await query(
    `SELECT t.id,t.entity_type,t.entity_id,t.payload,
      COALESCE(t.payload->>'name',t.payload->>'original_name',t.entity_type) AS display_name,
      t.deleted_at,t.purge_after,u.full_name AS deleted_by
     FROM trash_items t LEFT JOIN users u ON u.id=t.deleted_by
     WHERE t.organization_id=$1 AND t.restored_at IS NULL AND t.purged_at IS NULL
     ORDER BY t.deleted_at DESC LIMIT 500`,
    [req.user.organization_id]
  );
  res.json({items:result.rows});
});

router.post("/trash/:id/restore", requireAuth, requirePermission("trash.restore"), async (req,res) => {
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const found=await client.query(
      "SELECT * FROM trash_items WHERE id=$1 AND organization_id=$2 AND restored_at IS NULL AND purged_at IS NULL FOR UPDATE",
      [req.params.id,req.user.organization_id]
    );
    if(!found.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Запись в корзине не найдена"});}
    const item=found.rows[0];
    if(item.entity_type==="customer_group"){
      const restored=await client.query("UPDATE customer_groups SET deleted_at=NULL,updated_at=now() WHERE id=$1 AND organization_id=$2 AND deleted_at IS NOT NULL RETURNING id,name",
        [item.entity_id,req.user.organization_id]);
      if(!restored.rowCount){await client.query("ROLLBACK");return res.status(409).json({error:"Папку нельзя восстановить: запись уже отсутствует"});}
    }else if(item.entity_type==="object_document"){
      const document=await client.query("SELECT storage_key,object_id FROM object_documents WHERE id=$1 AND organization_id=$2 AND deleted_at IS NOT NULL",
        [item.entity_id,req.user.organization_id]);
      if(!document.rowCount){await client.query("ROLLBACK");return res.status(409).json({error:"Документ уже удалён вместе с объектом или отсутствует"});}
      let absolute;
      try{absolute=resolveDocumentStoragePath(uploadRoot,req.user.organization_id,document.rows[0].object_id,document.rows[0].storage_key);}
      catch{await client.query("ROLLBACK");return res.status(400).json({error:"Некорректный путь документа"});}
      if(!isInside(uploadRoot,absolute)){await client.query("ROLLBACK");return res.status(400).json({error:"Некорректный путь документа"});}
      const stat=await fs.lstat(absolute).catch(()=>null);
      if(!stat?.isFile()||stat.isSymbolicLink()){await client.query("ROLLBACK");return res.status(409).json({error:"Файл документа отсутствует; восстановление невозможно"});}
      await client.query("UPDATE object_documents SET deleted_at=NULL WHERE id=$1 AND organization_id=$2",[item.entity_id,req.user.organization_id]);
    }else{
      await client.query("ROLLBACK");return res.status(400).json({error:"Этот тип записи пока нельзя восстановить из корзины"});
    }
    await client.query("UPDATE trash_items SET restored_at=now() WHERE id=$1",[item.id]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'trash.item_restored',$3,$4,$5)",
      [req.user.organization_id,req.user.id,item.entity_type,item.entity_id,JSON.stringify({trashItemId:item.id})]);
    await client.query("COMMIT");
    res.json({restored:true,id:item.id});
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    if(error.code==="23505")return res.status(409).json({error:"Нельзя восстановить: папка с таким названием уже существует"});
    throw error;
  }finally{client.release();}
});

async function purgeTrashItem({organizationId,trashId,actorId=null,automatic=false,confirmationName=null}){
  const client=await pool.connect();
  let documentStorageKey=null;
  try{
    await client.query("BEGIN");
    const found=await client.query(
      "SELECT * FROM trash_items WHERE id=$1 AND organization_id=$2 AND restored_at IS NULL AND purged_at IS NULL FOR UPDATE",
      [trashId,organizationId]
    );
    if(!found.rowCount){await client.query("ROLLBACK");return {skipped:"not_found"};}
    const item=found.rows[0];
    const displayName=item.payload?.name||item.payload?.original_name||item.entity_type;
    if(!automatic&&confirmationName!==displayName){await client.query("ROLLBACK");return {skipped:"confirmation_mismatch"};}
    if(item.entity_type==="customer_group"){
      await client.query("DELETE FROM customer_groups WHERE id=$1 AND organization_id=$2 AND deleted_at IS NOT NULL",[item.entity_id,organizationId]);
    }else if(item.entity_type==="object_document"){
      const doc=await client.query("DELETE FROM object_documents WHERE id=$1 AND organization_id=$2 AND deleted_at IS NOT NULL RETURNING storage_key,object_id",[item.entity_id,organizationId]);
      if(doc.rowCount){documentStorageKey=doc.rows[0].storage_key;await client.query("INSERT INTO trash_file_cleanup_queue(organization_id,storage_key) VALUES($1,$2)",[organizationId,documentStorageKey]);}
    }else{
      await client.query("ROLLBACK");return {skipped:"unsupported_entity"};
    }
    await client.query("UPDATE trash_items SET purged_at=now() WHERE id=$1",[item.id]);
    await client.query("INSERT INTO data_purge_audit(organization_id,actor_id,customer_name,action,details) VALUES($1,$2,$3,'purged',$4)",
      [organizationId,actorId,String(displayName),JSON.stringify({entityType:item.entity_type,trashItemId:item.id,automatic})]);
    await client.query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'trash.item_purged',$3,$4,$5)",
      [organizationId,actorId,item.entity_type,item.entity_id,JSON.stringify({trashItemId:item.id,automatic})]);
    await client.query("COMMIT");
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
  await processTrashFileQueue();
  return {purged:true};
}

router.delete("/trash/:id", requireAuth, requirePermission("trash.purge"), async (req,res) => {
  const parsed=z.object({confirmationName:z.string().trim().min(1).max(255)}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Введите название записи для подтверждения"});
  const result=await purgeTrashItem({organizationId:req.user.organization_id,trashId:req.params.id,actorId:req.user.id,confirmationName:parsed.data.confirmationName});
  if(result.skipped)return res.status(409).json({error:result.skipped==="confirmation_mismatch"?"Название записи не совпадает":"Запись в корзине недоступна"});
  res.json(result);
});

async function processTrashFileQueue(){
  const pending=await query("SELECT id,organization_id,storage_key FROM trash_file_cleanup_queue WHERE processed_at IS NULL ORDER BY created_at LIMIT 100");
  const realRoot=await fs.realpath(uploadRoot);
  for(const item of pending.rows){
    let target;
    try{target=resolveStoredDocumentPath(uploadRoot,item.organization_id,item.storage_key);}
    catch{
      await query("UPDATE trash_file_cleanup_queue SET attempts=attempts+1,last_error='Unsafe cleanup path' WHERE id=$1",[item.id]);
      continue;
    }
    if(!isInside(uploadRoot,target)){
      await query("UPDATE trash_file_cleanup_queue SET attempts=attempts+1,last_error='Unsafe cleanup path' WHERE id=$1",[item.id]);
      continue;
    }
    try{
      const realTarget=await fs.realpath(target).catch(error=>error.code==="ENOENT"?null:Promise.reject(error));
      if(realTarget&&!isInside(realRoot,realTarget)){
        await query("UPDATE trash_file_cleanup_queue SET attempts=attempts+1,last_error='Resolved path escapes upload root' WHERE id=$1",[item.id]);
        continue;
      }
      const stat=await fs.lstat(target).catch(error=>error.code==="ENOENT"?null:Promise.reject(error));
      if(stat?.isSymbolicLink()){
        await query("UPDATE trash_file_cleanup_queue SET attempts=attempts+1,last_error='Refusing to remove symbolic link' WHERE id=$1",[item.id]);
        continue;
      }
      await fs.rm(target,{force:true});
      await query("UPDATE trash_file_cleanup_queue SET processed_at=now(),attempts=attempts+1,last_error=NULL WHERE id=$1",[item.id]);
    }catch(error){
      await query("UPDATE trash_file_cleanup_queue SET attempts=attempts+1,last_error=$2 WHERE id=$1",[item.id,String(error.message).slice(0,1000)]);
    }
  }
}

async function processExpiredTrash(){
  const due=await query("SELECT id,organization_id FROM trash_items WHERE restored_at IS NULL AND purged_at IS NULL AND purge_after<=now() ORDER BY purge_after LIMIT 100");
  for(const item of due.rows){
    try{await purgeTrashItem({organizationId:item.organization_id,trashId:item.id,automatic:true});}
    catch(error){console.error("ServiceFlow automatic trash purge failed:",item.id,error.message);}
  }
}

router.get("/retention/customers", requireAuth, requirePermission("retention.view"), async (req,res) => {
  const result=await query(
    `SELECT c.id,c.name,c.legal_name,c.is_archived,r.status,r.retention_started_at,r.retention_until,r.hold,r.hold_reason,r.archived_at,r.purge_due_at,
      (SELECT count(*)::int FROM objects o WHERE o.organization_id=c.organization_id AND o.customer_id=c.id) AS objects_count,
      (SELECT count(*)::int FROM contracts ct WHERE ct.organization_id=c.organization_id AND ct.customer_id=c.id) AS contracts_count
     FROM customers c LEFT JOIN customer_retention r ON r.customer_id=c.id AND r.organization_id=c.organization_id
     WHERE c.organization_id=$1 AND c.deleted_at IS NULL
     ORDER BY r.retention_until NULLS LAST,c.name`,
    [req.user.organization_id]
  );
  res.json({items:result.rows});
});

router.post("/retention/customers/:id/archive", requireAuth, requirePermission("retention.manage"), async (req,res) => {
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const customer=await client.query("SELECT id,name FROM customers WHERE id=$1 AND organization_id=$2 AND deleted_at IS NULL FOR UPDATE",[req.params.id,req.user.organization_id]);
    if(!customer.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Контрагент не найден"});}
    const blockers=await client.query(
      "SELECT 1 FROM contracts WHERE organization_id=$1 AND customer_id=$2 AND (status='draft' OR (status='active' AND end_date>=CURRENT_DATE)) LIMIT 1",
      [req.user.organization_id,req.params.id]
    );
    if(blockers.rowCount){await client.query("ROLLBACK");return res.status(409).json({error:"Нельзя архивировать контрагента с черновым или действующим договором"});}
    const retentionStart=await client.query(
      "SELECT COALESCE(MAX(COALESCE(terminated_at,end_date)),CURRENT_DATE)::date AS start_date FROM contracts WHERE organization_id=$1 AND customer_id=$2",
      [req.user.organization_id,req.params.id]
    );
    const startDate=retentionStart.rows[0].start_date;
    const retentionUntil=await client.query("SELECT ($1::date+interval '1 year')::date AS retention_until",[startDate]);
    await client.query("UPDATE customers SET is_archived=true,updated_at=now() WHERE id=$1 AND organization_id=$2",[req.params.id,req.user.organization_id]);
    await client.query(
      `INSERT INTO customer_retention(organization_id,customer_id,status,retention_started_at,retention_until,archived_at)
       VALUES($1,$2,'retention',$3::date,$4::date,now())
       ON CONFLICT(organization_id,customer_id) DO UPDATE SET status='retention',
         retention_started_at=GREATEST(COALESCE(customer_retention.retention_started_at,EXCLUDED.retention_started_at),EXCLUDED.retention_started_at),
         retention_until=GREATEST(COALESCE(customer_retention.retention_until,EXCLUDED.retention_until),EXCLUDED.retention_until),
         archived_at=COALESCE(customer_retention.archived_at,now()),purge_due_at=NULL,updated_at=now()`,
      [req.user.organization_id,req.params.id,startDate,retentionUntil.rows[0].retention_until]
    );
    await client.query("INSERT INTO data_purge_audit(organization_id,actor_id,customer_id,customer_name,action,details) VALUES($1,$2,$3,$4,'retention_started',$5)",
      [req.user.organization_id,req.user.id,req.params.id,customer.rows[0].name,JSON.stringify({retentionMonths:12,manual:true})]);
    await client.query("COMMIT");
    res.json({archived:true,retentionMonths:12});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});

router.patch("/retention/customers/:id/hold", requireAuth, requirePermission("retention.manage"), async (req,res) => {
  const parsed=z.object({hold:z.boolean(),reason:z.string().trim().max(1000).optional()}).safeParse(req.body);
  if(!parsed.success|| (parsed.data.hold&&!parsed.data.reason))return res.status(400).json({error:"Для запрета удаления укажите причину"});
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    const customer=await client.query("SELECT id,name FROM customers WHERE id=$1 AND organization_id=$2 FOR UPDATE",[req.params.id,req.user.organization_id]);
    if(!customer.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Контрагент не найден"});}
    await client.query(
      `INSERT INTO customer_retention(organization_id,customer_id,status,hold,hold_reason)
       VALUES($1,$2,'active',$3,$4)
       ON CONFLICT(organization_id,customer_id) DO UPDATE SET hold=EXCLUDED.hold,hold_reason=EXCLUDED.hold_reason,updated_at=now()`,
      [req.user.organization_id,req.params.id,parsed.data.hold,parsed.data.hold?parsed.data.reason:null]
    );
    await client.query("INSERT INTO data_purge_audit(organization_id,actor_id,customer_id,customer_name,action,details) VALUES($1,$2,$3,$4,$5,$6)",
      [req.user.organization_id,req.user.id,req.params.id,customer.rows[0].name,parsed.data.hold?"hold_set":"hold_released",JSON.stringify({reason:parsed.data.reason||null})]);
    await client.query("COMMIT");
    res.json({customerId:req.params.id,hold:parsed.data.hold});
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{client.release();}
});


router.get("/retention/customers/:id/purge-preview", requireAuth, requirePermission("retention.view"), async (req,res) => {
  const customer=await query("SELECT id,name FROM customers WHERE id=$1 AND organization_id=$2",[req.params.id,req.user.organization_id]);
  if(!customer.rowCount)return res.status(404).json({error:"Контрагент не найден"});
  const result=await query(
    `WITH object_ids AS (
       SELECT id FROM objects WHERE organization_id=$1 AND customer_id=$2
     ), ticket_ids AS (
       SELECT id FROM tickets WHERE organization_id=$1 AND object_id IN (SELECT id FROM object_ids)
     )
     SELECT
       (SELECT count(*)::int FROM object_ids) AS objects,
       (SELECT count(*)::int FROM ticket_ids) AS tickets,
       (SELECT count(*)::int FROM contracts WHERE organization_id=$1 AND customer_id=$2) AS contracts,
       (SELECT count(*)::int FROM customer_contacts WHERE organization_id=$1 AND customer_id=$2) AS contacts,
       (SELECT count(*)::int FROM object_documents WHERE organization_id=$1 AND object_id IN (SELECT id FROM object_ids)) AS documents,
       (SELECT COALESCE(sum(file_size),0)::bigint FROM object_documents WHERE organization_id=$1 AND object_id IN (SELECT id FROM object_ids)) AS document_bytes,
       (SELECT count(*)::int FROM object_comments WHERE organization_id=$1 AND object_id IN (SELECT id FROM object_ids)) AS object_comments,
       (SELECT count(*)::int FROM ticket_comments WHERE organization_id=$1 AND ticket_id IN (SELECT id FROM ticket_ids)) AS ticket_comments,
       (SELECT count(*)::int FROM ticket_reports WHERE organization_id=$1 AND ticket_id IN (SELECT id FROM ticket_ids)) AS ticket_reports,
       (SELECT count(*)::int FROM procurement_requests WHERE organization_id=$1 AND (object_id IN (SELECT id FROM object_ids) OR ticket_id IN (SELECT id FROM ticket_ids))) AS procurement_requests,
       (SELECT count(*)::int FROM maintenance_plans WHERE organization_id=$1 AND object_id IN (SELECT id FROM object_ids)) AS maintenance_plans,
       (SELECT count(*)::int FROM maintenance_visits WHERE organization_id=$1 AND object_id IN (SELECT id FROM object_ids)) AS maintenance_visits`,
    [req.user.organization_id,req.params.id]
  );
  await query("INSERT INTO data_purge_audit(organization_id,actor_id,customer_id,customer_name,action,details) VALUES($1,$2,$3,$4,'purge_previewed',$5)",
    [req.user.organization_id,req.user.id,req.params.id,customer.rows[0].name,JSON.stringify(result.rows[0])]);
  res.json({customer:customer.rows[0],impact:result.rows[0]});
});

async function purgeCustomerData({organizationId,customerId,actorId,force=false,reason="Automatic contract retention"}) {
  const client=await pool.connect();
  let createdExportPath=null;
  let objectIds=[];
  let customerName="";
  try{
    await client.query("BEGIN");
    const found=await client.query(
      `SELECT c.id,c.name,r.hold,r.retention_until,r.status
       FROM customers c LEFT JOIN customer_retention r ON r.customer_id=c.id AND r.organization_id=c.organization_id
       WHERE c.id=$1 AND c.organization_id=$2 FOR UPDATE OF c`,
      [customerId,organizationId]
    );
    if(!found.rowCount){await client.query("ROLLBACK");return {skipped:"not_found"};}
    const state=found.rows[0];customerName=state.name;
    if(state.hold){await client.query("ROLLBACK");return {skipped:"legal_hold"};}
    if(!force){
      if(state.status!=="purge_due"||!state.retention_until||new Date(state.retention_until)>new Date()){
        await client.query("ROLLBACK");return {skipped:"retention_not_due"};
      }
    }
    // Forced purge may bypass the one-year retention deadline, but it must never
    // bypass a current or draft contract. The customer row is locked above, so
    // contract creation using its foreign key cannot race this protection check.
    const active=await client.query(
      "SELECT 1 FROM contracts WHERE organization_id=$1 AND customer_id=$2 AND (status='draft' OR (status='active' AND end_date>=CURRENT_DATE)) LIMIT 1",
      [organizationId,customerId]
    );
    if(active.rowCount){await client.query("ROLLBACK");return {skipped:"active_contract"};}
    // Lock parent rows before export so new tickets, comments and documents cannot appear after the snapshot.
    const objects=await client.query("SELECT id FROM objects WHERE organization_id=$1 AND customer_id=$2 FOR UPDATE",[organizationId,customerId]);
    objectIds=objects.rows.map(row=>row.id);
    const tickets=await client.query("SELECT id FROM tickets WHERE organization_id=$1 AND object_id=ANY($2::uuid[]) FOR UPDATE",[organizationId,objectIds]);
    const ticketIds=tickets.rows.map(row=>row.id);
    const plans=await client.query("SELECT id FROM maintenance_plans WHERE organization_id=$1 AND object_id=ANY($2::uuid[]) FOR UPDATE",[organizationId,objectIds]);
    const planIds=plans.rows.map(row=>row.id);
    await client.query("SELECT id FROM customer_contacts WHERE organization_id=$1 AND customer_id=$2 FOR UPDATE",[organizationId,customerId]);
    await client.query("SELECT id FROM customer_departments WHERE organization_id=$1 AND customer_id=$2 FOR UPDATE",[organizationId,customerId]);
    await client.query("SELECT id FROM object_documents WHERE organization_id=$1 AND object_id=ANY($2::uuid[]) FOR UPDATE",[organizationId,objectIds]);
    await client.query("SELECT id FROM object_comments WHERE organization_id=$1 AND object_id=ANY($2::uuid[]) FOR UPDATE",[organizationId,objectIds]);
    await client.query("SELECT object_id FROM object_responsibles WHERE organization_id=$1 AND object_id=ANY($2::uuid[]) FOR UPDATE",[organizationId,objectIds]);
    await client.query("SELECT id FROM ticket_comments WHERE organization_id=$1 AND ticket_id=ANY($2::uuid[]) FOR UPDATE",[organizationId,ticketIds]);
    await client.query("SELECT id FROM ticket_reports WHERE organization_id=$1 AND ticket_id=ANY($2::uuid[]) FOR UPDATE",[organizationId,ticketIds]);
    await client.query("SELECT id FROM ticket_transfer_offers WHERE organization_id=$1 AND ticket_id=ANY($2::uuid[]) FOR UPDATE",[organizationId,ticketIds]);
    await client.query("SELECT id FROM procurement_requests WHERE organization_id=$1 AND (object_id=ANY($2::uuid[]) OR ticket_id=ANY($3::uuid[])) FOR UPDATE",[organizationId,objectIds,ticketIds]);
    await client.query("SELECT id FROM maintenance_visits WHERE organization_id=$1 AND (object_id=ANY($2::uuid[]) OR plan_id=ANY($3::uuid[])) FOR UPDATE",[organizationId,objectIds,planIds]);
    const createdExport=await createCustomerExport({organizationId,customerId,actorId,dbClient:client});
    createdExportPath=createdExport.archivePath;
    const procurement=await client.query(
      "SELECT id FROM procurement_requests WHERE organization_id=$1 AND (object_id=ANY($2::uuid[]) OR ticket_id=ANY($3::uuid[]))",
      [organizationId,objectIds,ticketIds]
    );
    const procurementIds=procurement.rows.map(row=>row.id);
    const contractRows=await client.query("SELECT id FROM contracts WHERE organization_id=$1 AND customer_id=$2",[organizationId,customerId]);
    const contractIds=contractRows.rows.map(row=>row.id);

    await client.query("DELETE FROM notifications WHERE organization_id=$1 AND entity_type='contract' AND entity_id=ANY($2::uuid[])",[organizationId,contractIds]);
    await client.query("DELETE FROM activity_log WHERE organization_id=$1 AND entity_type='contract' AND entity_id=ANY($2::uuid[])",[organizationId,contractIds]);

    await client.query(
      `DELETE FROM notifications WHERE organization_id=$1 AND
       ((entity_type='object' AND entity_id=ANY($2::uuid[]))
        OR (entity_type='ticket' AND entity_id=ANY($3::uuid[]))
        OR (entity_type='maintenance_plan' AND entity_id=ANY($4::uuid[]))
        OR (entity_type='procurement' AND entity_id=ANY($5::uuid[])))`,
      [organizationId,objectIds,ticketIds,planIds,procurementIds]
    );
    await client.query(
      `DELETE FROM activity_log WHERE organization_id=$1 AND
       ((entity_type='customer' AND entity_id=$2)
        OR (entity_type='object' AND entity_id=ANY($3::uuid[]))
        OR (entity_type='ticket' AND entity_id=ANY($4::uuid[]))
        OR (entity_type='maintenance_plan' AND entity_id=ANY($5::uuid[]))
        OR (entity_type='procurement' AND entity_id=ANY($6::uuid[])))`,
      [organizationId,customerId,objectIds,ticketIds,planIds,procurementIds]
    );
    await client.query("DELETE FROM procurement_requests WHERE organization_id=$1 AND id=ANY($2::uuid[])",[organizationId,procurementIds]);
    await client.query("DELETE FROM tickets WHERE organization_id=$1 AND id=ANY($2::uuid[])",[organizationId,ticketIds]);
    await client.query("DELETE FROM objects WHERE organization_id=$1 AND id=ANY($2::uuid[])",[organizationId,objectIds]);
    await client.query("DELETE FROM contracts WHERE organization_id=$1 AND customer_id=$2",[organizationId,customerId]);
    await client.query(
      "INSERT INTO data_purge_audit(organization_id,actor_id,customer_id,customer_name,action,details) VALUES($1,$2,$3,$4,'purged',$5)",
      [organizationId,actorId,customerId,customerName,JSON.stringify({reason,objectCount:objectIds.length,ticketCount:ticketIds.length,contractCount:contractIds.length,forced:force})]
    );
    for(const objectId of objectIds){
      await client.query("INSERT INTO purge_file_cleanup_queue(organization_id,object_id) VALUES($1,$2)",[organizationId,objectId]);
    }
    await client.query("DELETE FROM customers WHERE id=$1 AND organization_id=$2",[customerId,organizationId]);
    await client.query("COMMIT");
  }catch(error){
    await client.query("ROLLBACK").catch(()=>{});
    if(createdExportPath)await fs.rm(createdExportPath,{force:true}).catch(()=>{});
    throw error;
  }
  finally{client.release();}
  await processPurgeFileQueue();
  return {purged:true,customerName,objectCount:objectIds.length};
}

const uploadRoot=process.env.UPLOAD_DIR||"/var/lib/serviceflow/uploads";
if(!path.isAbsolute(uploadRoot))throw new Error("UPLOAD_DIR must be an absolute path");
const archiveRoot=path.join(uploadRoot,".archives");
const execFileAsync=promisify(execFile);
function isInside(root,candidate){const relative=path.relative(root,candidate);return relative!==""&&!relative.startsWith(".."+path.sep)&&relative!==".."&&!path.isAbsolute(relative);}

async function createCustomerExport({organizationId,customerId,actorId=null,dbClient=null}){
  organizationId=normalizeStorageUuid(organizationId);
  customerId=normalizeStorageUuid(customerId);
  const runQuery=dbClient?dbClient.query.bind(dbClient):query;
  const customerResult=await runQuery("SELECT * FROM customers WHERE id=$1 AND organization_id=$2",[customerId,organizationId]);
  if(!customerResult.rowCount)throw new Error("Контрагент не найден для экспорта");
  const objectsResult=await runQuery("SELECT * FROM objects WHERE organization_id=$1 AND customer_id=$2 ORDER BY name",[organizationId,customerId]);
  const objectIds=objectsResult.rows.map(row=>row.id);
  const ticketsResult=await runQuery("SELECT * FROM tickets WHERE organization_id=$1 AND object_id=ANY($2::uuid[]) ORDER BY created_at",[organizationId,objectIds]);
  const ticketIds=ticketsResult.rows.map(row=>row.id);
  const contractsResult=await runQuery("SELECT * FROM contracts WHERE organization_id=$1 AND customer_id=$2 ORDER BY start_date",[organizationId,customerId]);
  const contractIds=contractsResult.rows.map(row=>row.id);
  const plansResult=await runQuery("SELECT * FROM maintenance_plans WHERE organization_id=$1 AND object_id=ANY($2::uuid[])",[organizationId,objectIds]);
  const planIds=plansResult.rows.map(row=>row.id);
  const procurementResult=await runQuery("SELECT * FROM procurement_requests WHERE organization_id=$1 AND (object_id=ANY($2::uuid[]) OR ticket_id=ANY($3::uuid[]))",[organizationId,objectIds,ticketIds]);
  const procurementIds=procurementResult.rows.map(row=>row.id);
  const docsResult=await runQuery("SELECT * FROM object_documents WHERE organization_id=$1 AND object_id=ANY($2::uuid[]) ORDER BY created_at",[organizationId,objectIds]);
  const totalDocumentBytes=docsResult.rows.reduce((total,row)=>total+Number(row.file_size||0),0);
  const maxExportBytes=Number(process.env.MAX_CUSTOMER_EXPORT_BYTES||536870912);
  if(!Number.isFinite(maxExportBytes)||maxExportBytes<1||totalDocumentBytes>maxExportBytes)throw new Error("Размер вложений превышает безопасный лимит экспорта (512 МБ по умолчанию)");
  const [contacts,departments,responsibles,contractObjects,ticketComments,ticketReports,transferOffers,objectComments,maintenanceVisits,activity,retention]=await Promise.all([
    runQuery("SELECT * FROM customer_contacts WHERE organization_id=$1 AND customer_id=$2",[organizationId,customerId]),
    runQuery("SELECT * FROM customer_departments WHERE organization_id=$1 AND customer_id=$2",[organizationId,customerId]),
    runQuery("SELECT * FROM object_responsibles WHERE organization_id=$1 AND object_id=ANY($2::uuid[])",[organizationId,objectIds]),
    runQuery("SELECT * FROM contract_objects WHERE organization_id=$1 AND contract_id=ANY($2::uuid[])",[organizationId,contractIds]),
    runQuery("SELECT * FROM ticket_comments WHERE organization_id=$1 AND ticket_id=ANY($2::uuid[])",[organizationId,ticketIds]),
    runQuery("SELECT * FROM ticket_reports WHERE organization_id=$1 AND ticket_id=ANY($2::uuid[])",[organizationId,ticketIds]),
    runQuery("SELECT * FROM ticket_transfer_offers WHERE organization_id=$1 AND ticket_id=ANY($2::uuid[])",[organizationId,ticketIds]),
    runQuery("SELECT * FROM object_comments WHERE organization_id=$1 AND object_id=ANY($2::uuid[])",[organizationId,objectIds]),
    runQuery("SELECT * FROM maintenance_visits WHERE organization_id=$1 AND (object_id=ANY($2::uuid[]) OR plan_id=ANY($3::uuid[]))",[organizationId,objectIds,planIds]),
    runQuery("SELECT * FROM activity_log WHERE organization_id=$1 AND ((entity_type='customer' AND entity_id=$2) OR (entity_type='object' AND entity_id=ANY($3::uuid[])) OR (entity_type='ticket' AND entity_id=ANY($4::uuid[]))) ORDER BY created_at",[organizationId,customerId,objectIds,ticketIds]),
    runQuery("SELECT * FROM customer_retention WHERE organization_id=$1 AND customer_id=$2",[organizationId,customerId])
  ]);
  await fs.mkdir(archiveRoot,{recursive:true,mode:0o700});
  const archiveRootStat=await fs.lstat(archiveRoot);
  const realUploadRoot=await fs.realpath(uploadRoot);
  const realArchiveRoot=await fs.realpath(archiveRoot);
  if(archiveRootStat.isSymbolicLink()||!isInside(realUploadRoot,realArchiveRoot))throw new Error("Каталог архивов находится вне хранилища или является ссылкой");
  const work=await fs.mkdtemp(path.join(archiveRoot,".export-"));
  const docsDir=path.join(work,"documents");
  await fs.mkdir(docsDir,{recursive:true,mode:0o700});
  const documentManifest=[];
  let archivePath=null;
  try{
    for(const doc of docsResult.rows){
      const storageMatch=typeof doc.storage_key==="string"
        ? doc.storage_key.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:pdf|doc|docx|xls|xlsx|txt|csv|png|jpg|jpeg))$/i)
        : null;
      if(!storageMatch||storageMatch[1].toLowerCase()!==organizationId||storageMatch[2].toLowerCase()!==normalizeStorageUuid(doc.object_id)){
        throw new Error("Обнаружен небезопасный путь вложения; экспорт остановлен");
      }
      const source=path.join(uploadRoot,storageMatch[1],storageMatch[2],storageMatch[3]);
      if(!isInside(uploadRoot,source))throw new Error("Обнаружен небезопасный путь вложения; экспорт остановлен");
      const realRoot=await fs.realpath(uploadRoot);
      const realSource=await fs.realpath(source);
      if(!isInside(realRoot,realSource))throw new Error("Путь вложения выходит за пределы хранилища; экспорт остановлен");
      const stat=await fs.lstat(source);
      if(!stat.isFile()||stat.isSymbolicLink())throw new Error("Файл вложения отсутствует или имеет небезопасный тип; экспорт остановлен");
      const relativeName=randomUUID()+path.extname(storageMatch[3]).toLowerCase();
      await fs.copyFile(source,path.join(docsDir,relativeName));
      documentManifest.push({id:doc.id,object_id:doc.object_id,original_name:doc.original_name,content_type:doc.content_type,file_size:doc.file_size,created_at:doc.created_at,archive_path:"documents/"+relativeName});
    }
    const metadata={format:"ServiceFlow customer archive",format_version:1,exported_at:new Date().toISOString(),customer:customerResult.rows[0],objects:objectsResult.rows,contacts:contacts.rows,departments:departments.rows,object_responsibles:responsibles.rows,contracts:contractsResult.rows,contract_objects:contractObjects.rows,tickets:ticketsResult.rows,ticket_comments:ticketComments.rows,ticket_reports:ticketReports.rows,ticket_transfer_offers:transferOffers.rows,procurement_requests:procurementResult.rows,object_comments:objectComments.rows,maintenance_plans:plansResult.rows,maintenance_visits:maintenanceVisits.rows,documents:documentManifest,activity_log:activity.rows,retention:retention.rows[0]||null};
    await fs.writeFile(path.join(work,"metadata.json"),JSON.stringify(metadata,null,2),{mode:0o600});
    const fileName="customer-"+customerId+"-"+new Date().toISOString().replace(/[:.]/g,"-")+".tar.gz";
    archivePath=path.join(archiveRoot,fileName);
    await execFileAsync("tar",["-czf",archivePath,"-C",work,"metadata.json","documents"],{maxBuffer:1024*1024});
    const hash=createHash("sha256");let size=0;
    for await(const chunk of createReadStream(archivePath)){hash.update(chunk);size+=chunk.length;}
    const checksum=hash.digest("hex");
    const inserted=await runQuery("INSERT INTO customer_exports(organization_id,customer_id,customer_name,archive_path,sha256,size_bytes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,customer_name,sha256,size_bytes,created_at,expires_at",
      [organizationId,customerId,customerResult.rows[0].name,path.relative(uploadRoot,archivePath),checksum,size,actorId]);
    await runQuery("INSERT INTO data_purge_audit(organization_id,actor_id,customer_id,customer_name,action,details,package_checksum) VALUES($1,$2,$3,$4,'exported',$5,$6)",
      [organizationId,actorId,customerId,customerResult.rows[0].name,JSON.stringify({sizeBytes:size,documentCount:documentManifest.length,expiresInDays:30}),checksum]);
    return {...inserted.rows[0],archivePath};
  }catch(error){
    if(archivePath)await fs.rm(archivePath,{force:true}).catch(()=>{});
    await fs.rm(work,{recursive:true,force:true}).catch(()=>{});
    throw error;
  }finally{
    await fs.rm(work,{recursive:true,force:true}).catch(()=>{});
  }
}

async function processPurgeFileQueue(){
  const pending=await query("SELECT id,organization_id,object_id FROM purge_file_cleanup_queue WHERE processed_at IS NULL ORDER BY created_at LIMIT 50");
  for(const item of pending.rows){
    const target=resolveObjectStorageDirectory(uploadRoot,item.organization_id,item.object_id);
    const relative=path.relative(uploadRoot,target);
    if(!relative||relative.startsWith(".."+path.sep)||path.isAbsolute(relative)){
      await query("UPDATE purge_file_cleanup_queue SET attempts=attempts+1,last_error='Unsafe cleanup path' WHERE id=$1",[item.id]);
      continue;
    }
    try{
      const realRoot=await fs.realpath(uploadRoot);
      const realTarget=await fs.realpath(target).catch(error=>error.code==="ENOENT"?null:Promise.reject(error));
      const stat=await fs.lstat(target).catch(error=>error.code==="ENOENT"?null:Promise.reject(error));
      if((realTarget&&!isInside(realRoot,realTarget))||stat?.isSymbolicLink())throw new Error("Refusing unsafe cleanup path");
      await fs.rm(target,{recursive:true,force:true});
      await query("UPDATE purge_file_cleanup_queue SET processed_at=now(),attempts=attempts+1,last_error=NULL WHERE id=$1",[item.id]);
    }catch(error){
      await query("UPDATE purge_file_cleanup_queue SET attempts=attempts+1,last_error=$2 WHERE id=$1",[item.id,String(error.message).slice(0,1000)]);
    }
  }
}

router.post("/retention/customers/:id/purge", requireAuth, requirePermission("retention.purge"), async (req,res) => {
  const parsed=z.object({confirmationName:z.string().trim().min(1).max(180),reason:z.string().trim().min(5).max(1000),force:z.boolean().default(false)}).safeParse(req.body);
  if(!parsed.success)return res.status(400).json({error:"Для очистки укажите точное название контрагента и причину"});
  const found=await query("SELECT name FROM customers WHERE id=$1 AND organization_id=$2",[req.params.id,req.user.organization_id]);
  if(!found.rowCount)return res.status(404).json({error:"Контрагент не найден"});
  if(found.rows[0].name!==parsed.data.confirmationName)return res.status(400).json({error:"Название контрагента не совпадает"});
  const result=await purgeCustomerData({organizationId:req.user.organization_id,customerId:req.params.id,actorId:req.user.id,force:parsed.data.force,reason:parsed.data.reason});
  if(result.skipped)return res.status(409).json({error:"Очистка пока недоступна",reason:result.skipped});
  res.json(result);
});



async function processExpiredCustomerExports(){
  const expired=await query("SELECT id FROM customer_exports WHERE expires_at<=now() ORDER BY expires_at LIMIT 50");
  const realRoot=await fs.realpath(uploadRoot);
  for(const item of expired.rows){
    const client=await pool.connect();
    try{
      await client.query("BEGIN");
      const record=await client.query("SELECT id,organization_id,customer_id,customer_name,archive_path FROM customer_exports WHERE id=$1 AND expires_at<=now() FOR UPDATE",[item.id]);
      if(!record.rowCount){await client.query("COMMIT");continue;}
      let target;
      try{target=resolveCustomerArchivePath(uploadRoot,record.rows[0].archive_path);}
      catch{
        await client.query("UPDATE customer_exports SET last_error='Unsafe archive path' WHERE id=$1",[item.id]);
        await client.query("COMMIT");
        continue;
      }
      if(!isInside(uploadRoot,target)){
        await client.query("UPDATE customer_exports SET last_error='Unsafe archive path' WHERE id=$1",[item.id]);
        await client.query("COMMIT");
        continue;
      }
      const realTarget=await fs.realpath(target).catch(error=>error.code==="ENOENT"?null:Promise.reject(error));
      const stat=await fs.lstat(target).catch(error=>error.code==="ENOENT"?null:Promise.reject(error));
      if((realTarget&&!isInside(realRoot,realTarget))||stat?.isSymbolicLink()){
        await client.query("UPDATE customer_exports SET last_error='Archive path is not a regular file inside upload root' WHERE id=$1",[item.id]);
        await client.query("COMMIT");
        continue;
      }
      await fs.rm(target,{force:true});
      await client.query("DELETE FROM customer_exports WHERE id=$1",[item.id]);
      await client.query(
        "INSERT INTO data_purge_audit(organization_id,customer_id,customer_name,action,details) VALUES($1,$2,$3,'purged',$4)",
        [record.rows[0].organization_id,record.rows[0].customer_id,record.rows[0].customer_name,JSON.stringify({customerExportExpired:true,exportId:item.id})]
      );
      await client.query("COMMIT");
    }catch(error){
      await client.query("ROLLBACK").catch(()=>{});
      await query("UPDATE customer_exports SET last_error=$2 WHERE id=$1",[item.id,String(error.message).slice(0,1000)]).catch(()=>{});
    }finally{client.release();}
  }
  // Recover abandoned temporary export work directories after a crashed API process.
  try{
    const entries=await fs.readdir(archiveRoot,{withFileTypes:true});
    const cutoff=Date.now()-24*60*60*1000;
    for(const entry of entries){
      if(!entry.name.startsWith(".export-")||!entry.isDirectory())continue;
      const target=path.join(archiveRoot,entry.name);
      const stat=await fs.lstat(target).catch(()=>null);
      if(stat?.isDirectory()&&!stat.isSymbolicLink()&&stat.mtimeMs<cutoff)await fs.rm(target,{recursive:true,force:true});
    }
  }catch(error){console.warn("Could not clean stale customer export work directories:",error.message);}
}


async function runStorageAlerts(){
  const organizations=await query("SELECT id FROM organizations");
  for(const organization of organizations.rows){
    const admins=await query("SELECT user_id FROM memberships WHERE organization_id=$1 AND role='admin' AND is_active=true",[organization.id]);
    if(!admins.rowCount)continue;
    let stats;
    try{stats=await readStorageStats(organization.id);}
    catch(error){console.warn("ServiceFlow storage monitor unavailable:",error.message);continue;}
    for(const threshold of [70,85,95]){
      if(stats.usedPercent>=threshold){
        const activated=await query(
          `INSERT INTO storage_alert_state(organization_id,threshold_percent,active,last_triggered_at,last_percent)
           VALUES($1,$2,true,now(),$3)
           ON CONFLICT(organization_id,threshold_percent) DO UPDATE SET active=true,last_triggered_at=now(),last_percent=$3,updated_at=now()
           WHERE storage_alert_state.active=false
           RETURNING threshold_percent`,
          [organization.id,threshold,stats.usedPercent]
        );
        if(activated.rowCount){
          await query(
            `INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id,category)
             SELECT $1,m.user_id,'Заканчивается место на сервере',
               'Использовано около '||$2||'% диска. Свободно '||round($3::numeric/1024/1024/1024,1)||' ГБ. Проверьте резервные копии, документы и Docker cache.',
               'storage',$1,'system'
             FROM memberships m WHERE m.organization_id=$1 AND m.role='admin' AND m.is_active=true`,
            [organization.id,stats.usedPercent,stats.availableBytes]
          );
        }
      }else if(stats.usedPercent<threshold-5){
        await query("UPDATE storage_alert_state SET active=false,updated_at=now() WHERE organization_id=$1 AND threshold_percent=$2 AND active=true",
          [organization.id,threshold]);
      }
    }
  }
}

export async function runRetentionSweep(){
  await query(
    `WITH due AS (
       SELECT c.organization_id,c.id AS contract_id,c.contract_number,c.end_date,c.customer_id,d.days_before,cu.name AS customer_name
       FROM contracts c
       JOIN customers cu ON cu.id=c.customer_id AND cu.organization_id=c.organization_id
       CROSS JOIN unnest(ARRAY[30,14,7,0]::smallint[]) AS d(days_before)
       WHERE c.status='active' AND c.start_date<=CURRENT_DATE AND c.end_date=CURRENT_DATE+d.days_before
     ), recipients AS (
       SELECT d.*,m.user_id
       FROM due d JOIN memberships m ON m.organization_id=d.organization_id AND m.is_active=true
       WHERE m.role='admin' OR (m.role='manager' AND COALESCE((m.permissions->>'contracts.view')::boolean,false)=true)
     ), logged AS (
       INSERT INTO contract_notification_log(organization_id,contract_id,user_id,days_before)
       SELECT organization_id,contract_id,user_id,days_before FROM recipients
       ON CONFLICT(contract_id,user_id,days_before) DO NOTHING
       RETURNING organization_id,contract_id,user_id,days_before
     )
     INSERT INTO notifications(organization_id,user_id,title,body,entity_type,entity_id,category)
     SELECT r.organization_id,r.user_id,
       CASE WHEN r.days_before=0 THEN 'Договор заканчивается сегодня' ELSE 'Скоро заканчивается договор' END,
       'Договор № '||r.contract_number||' · '||r.customer_name||
         CASE WHEN r.days_before=0 THEN ' — последний день действия.' ELSE ' — осталось '||r.days_before||' дн.' END,
       'contract',r.contract_id,'contracts'
     FROM logged l JOIN recipients r
       ON r.organization_id=l.organization_id AND r.contract_id=l.contract_id
       AND r.user_id=l.user_id AND r.days_before=l.days_before`
  );
  await query(
    `WITH expired_contracts AS (
       SELECT c.organization_id,c.customer_id,
         max(COALESCE(c.terminated_at,c.end_date)) AS last_service_date
       FROM contracts c
       WHERE c.status IN ('active','terminated','renewed')
       GROUP BY c.organization_id,c.customer_id
       HAVING bool_and(COALESCE(c.terminated_at,c.end_date)<=CURRENT_DATE)
         AND NOT EXISTS (SELECT 1 FROM contracts draft WHERE draft.organization_id=c.organization_id AND draft.customer_id=c.customer_id AND draft.status='draft')
         AND NOT EXISTS (
           SELECT 1 FROM contracts active
           WHERE active.organization_id=c.organization_id AND active.customer_id=c.customer_id
             AND active.status='active' AND active.end_date>=CURRENT_DATE
         )
     )
     INSERT INTO customer_retention(organization_id,customer_id,status,retention_started_at,retention_until,archived_at)
     SELECT e.organization_id,e.customer_id,'retention',e.last_service_date,
       (e.last_service_date + make_interval(years=>s.contract_retention_years))::date,now()
     FROM expired_contracts e
     JOIN organization_settings s ON s.organization_id=e.organization_id
     ON CONFLICT(organization_id,customer_id) DO UPDATE SET
       status='retention',
       retention_started_at=GREATEST(COALESCE(customer_retention.retention_started_at,EXCLUDED.retention_started_at),EXCLUDED.retention_started_at),
       retention_until=GREATEST(COALESCE(customer_retention.retention_until,EXCLUDED.retention_until),EXCLUDED.retention_until),
       archived_at=COALESCE(customer_retention.archived_at,now()),
       updated_at=now()
     WHERE customer_retention.status IN ('active','archived','retention')`
  );
  await query(
    `UPDATE customers c SET is_archived=true,updated_at=now()
     FROM customer_retention r
     WHERE r.organization_id=c.organization_id AND r.customer_id=c.id
       AND r.status IN ('retention','purge_due')`
  );
  await query(
    `UPDATE customer_retention r SET status='purge_due',purge_due_at=now(),updated_at=now()
     FROM organization_settings s
     WHERE s.organization_id=r.organization_id AND s.contract_auto_purge_enabled=true
       AND r.status='retention' AND r.hold=false AND r.retention_until<=CURRENT_DATE`
  );
  const due=await query(
    "SELECT organization_id,customer_id FROM customer_retention WHERE status='purge_due' AND hold=false ORDER BY retention_until LIMIT 25"
  );
  let purged=0;
  for(const item of due.rows){
    try{
      const result=await purgeCustomerData({
        organizationId:item.organization_id,customerId:item.customer_id,actorId:null,
        force:false,reason:"Automatic deletion after one-year post-contract retention"
      });
      if(result.purged)purged++;
    }catch(error){
      console.error("ServiceFlow automatic customer purge failed:",item.customer_id,error.message);
    }
  }
  await processPurgeFileQueue();
  await processExpiredCustomerExports();
  await processExpiredTrash();
  await processTrashFileQueue();
  await runStorageAlerts();
  return {purged,checked:due.rowCount};
}


let retentionTimer=null;
let retentionRun=null;
export function startRetentionWorker(){
  if(retentionTimer)return;
  const run=async()=>{
    if(retentionRun)return retentionRun;
    retentionRun=(async()=>{
      try{
        const result=await runRetentionSweep();
        if(result.checked||result.purged)console.log("ServiceFlow retention sweep:",result);
      }catch(error){console.error("ServiceFlow retention sweep failed:",error.message);}
      finally{retentionRun=null;}
    })();
    return retentionRun;
  };
  void run();
  retentionTimer=setInterval(()=>void run(),6*60*60*1000);
  retentionTimer.unref?.();
}
export async function stopRetentionWorker(){
  if(retentionTimer){clearInterval(retentionTimer);retentionTimer=null;}
  if(retentionRun)await retentionRun;
}

export default router;
