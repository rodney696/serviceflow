import { Router } from "express";
import { z } from "zod";
import { pool, query } from "./db.js";
import { requireAuth, requirePermission } from "./auth.js";

const router = Router();
const dateSchema = z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/);
const contractSchema = z.object({
  customerId: z.string().uuid(),
  contractNumber: z.string().trim().min(1).max(120),
  startDate: dateSchema,
  endDate: dateSchema,
  status: z.enum(["draft","active","terminated","renewed"]).optional(),
  notes: z.string().max(10000).optional().nullable(),
  objectIds: z.array(z.string().uuid()).max(500).default([])
}).refine(value => value.endDate >= value.startDate, { message: "Дата окончания не может быть раньше даты начала" });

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
     FROM contracts c JOIN customers cu ON cu.id=c.customer_id AND cu.organization_id=c.organization_id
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
      "SELECT id FROM customers WHERE id=$1 AND organization_id=$2 FOR UPDATE",
      [value.customerId,req.user.organization_id]
    );
    if(!customer.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Контрагент не найден"});}
    if(value.objectIds.length){
      const objects=await client.query(
        "SELECT id FROM objects WHERE organization_id=$1 AND customer_id=$2 AND id=ANY($3::uuid[]) AND is_archived=false",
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
    await client.query("UPDATE customers SET is_archived=false,updated_at=now() WHERE id=$1 AND organization_id=$2",[value.customerId,req.user.organization_id]);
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
      "SELECT id,customer_id,status FROM contracts WHERE id=$1 AND organization_id=$2 FOR UPDATE",
      [req.params.id,req.user.organization_id]
    );
    if(!existing.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Договор не найден"});}
    if(existing.rows[0].customer_id!==value.customerId){
      await client.query("ROLLBACK");return res.status(400).json({error:"Нельзя перенести договор к другому контрагенту. Создайте новый договор."});
    }
    if(value.objectIds.length){
      const objects=await client.query(
        "SELECT id FROM objects WHERE organization_id=$1 AND customer_id=$2 AND id=ANY($3::uuid[]) AND is_archived=false",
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
  const result=await query(
    `UPDATE contracts SET status='terminated',terminated_at=COALESCE($1::date,CURRENT_DATE),notes=CASE WHEN $2::text IS NULL OR $2='' THEN notes ELSE concat_ws(E'\\n',notes,$2) END,updated_by=$3,updated_at=now()
     WHERE id=$4 AND organization_id=$5 AND status<>'draft'
     RETURNING id,customer_id,contract_number,terminated_at`,
    [parsed.data.terminatedAt||null,parsed.data.reason||null,req.user.id,req.params.id,req.user.organization_id]
  );
  if(!result.rowCount)return res.status(404).json({error:"Договор не найден или ещё не вступил в силу"});
  await query("INSERT INTO activity_log(organization_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'contract.terminated','contract',$3,$4)",
    [req.user.organization_id,req.user.id,result.rows[0].id,JSON.stringify({terminatedAt:result.rows[0].terminated_at,reason:parsed.data.reason||null})]);
  res.json(result.rows[0]);
});

router.get("/retention/customers", requireAuth, requirePermission("retention.view"), async (req,res) => {
  const result=await query(
    `SELECT c.id,c.name,c.legal_name,c.is_archived,r.status,r.retention_started_at,r.retention_until,r.hold,r.hold_reason,r.archived_at,r.purge_due_at,
      (SELECT count(*)::int FROM objects o WHERE o.organization_id=c.organization_id AND o.customer_id=c.id) AS objects_count,
      (SELECT count(*)::int FROM contracts ct WHERE ct.organization_id=c.organization_id AND ct.customer_id=c.id) AS contracts_count
     FROM customers c LEFT JOIN customer_retention r ON r.customer_id=c.id AND r.organization_id=c.organization_id
     WHERE c.organization_id=$1 AND (r.status IS NOT NULL OR c.is_archived=true)
     ORDER BY r.retention_until NULLS LAST,c.name`,
    [req.user.organization_id]
  );
  res.json({items:result.rows});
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

export default router;
