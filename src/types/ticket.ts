export type Ticket = {
  id:string;
  number:string|number;
  title:string;
  description:string;
  status:string;
  priority:string;
  object_id?:string|null;
  non_completion_reason?:string;
  planned_at?:string;
  deadline_at?:string;
  object_name?:string;
  assignee_name?:string;
  assignee_id?:string;
  created_at:string;
};