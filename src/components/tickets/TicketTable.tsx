import { EmptyState } from "../ui/EmptyState";
import type { Ticket } from "../../types/ticket";
import { statusNames, statusTone } from "../../constants/ticketStatus";

type TicketTableProps = {
  rows:Ticket[];
  onClaim?:(id:string)=>void;
  onOpen?:(ticket:Ticket)=>void;
  emptyText?:string;
};

export function TicketTable({rows,onClaim,onOpen,emptyText="Пока пусто"}:TicketTableProps) {
  return <div className="table-wrap ticket-table-wrap" role="region" aria-label="Таблица заявок" tabIndex={0}><table>
    <thead><tr><th scope="col">Номер</th><th scope="col">Заявка</th><th scope="col">Объект</th><th scope="col">Статус</th><th scope="col">Исполнитель</th><th scope="col">Срок</th><th scope="col">Действия</th></tr></thead>
    <tbody>{rows.map(ticket=><tr key={ticket.id}>
      <td className="ticket-id">#{ticket.number}</td>
      <td><button type="button" className="ticket-open" aria-label={`Открыть заявку №${ticket.number}: ${ticket.title}`} onClick={()=>onOpen?.(ticket)}>{ticket.title}</button>{(ticket.service_request_type_name||ticket.department_folder_name||ticket.location_text)&&<small style={{display:"block",marginTop:4,color:"#8290a6",fontSize:11}}>{[ticket.service_direction_name,ticket.service_request_type_name,ticket.department_folder_name,ticket.location_text].filter(Boolean).join(" · ")}</small>}</td>
      <td>{ticket.object_name||"—"}</td>
      <td><span className={"status "+(statusTone[ticket.status]||"gray")}>{statusNames[ticket.status]||ticket.status}</span></td>
      <td>{ticket.assignee_name||"Не назначен"}</td>
      <td>{ticket.deadline_at?new Date(ticket.deadline_at).toLocaleString("ru-RU",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}):"—"}</td>
      <td><div className="ticket-row-actions">
        {ticket.status==="new"&&!ticket.assignee_name&&onClaim&&<button type="button" className="claim-button" aria-label={`Принять заявку №${ticket.number}: ${ticket.title}`} onClick={()=>onClaim(ticket.id)}>Принять</button>}
        {onOpen&&<button type="button" className="claim-button" aria-label={`Открыть заявку №${ticket.number}: ${ticket.title}`} onClick={()=>onOpen(ticket)}>Открыть</button>}
      </div></td>
    </tr>)}{rows.length===0&&<tr className="table-empty-row"><td colSpan={7}><EmptyState text={emptyText}/></td></tr>}</tbody>
  </table></div>;
}