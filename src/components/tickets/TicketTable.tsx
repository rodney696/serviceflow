import { EmptyState } from "../ui/EmptyState";
import type { Ticket } from "../../types/ticket";
import { statusNames, statusTone } from "../../constants/ticketStatus";

type TicketTableProps = {
  rows:Ticket[];
  onClaim?:(id:string)=>void;
  onOpen?:(ticket:Ticket)=>void;
};

export function TicketTable({rows,onClaim,onOpen}:TicketTableProps) {
  return <div className="table-wrap"><table>
    <thead><tr><th>Номер</th><th>Заявка</th><th>Объект</th><th>Статус</th><th>Исполнитель</th><th>Срок</th><th></th></tr></thead>
    <tbody>{rows.map(ticket=><tr key={ticket.id}>
      <td className="ticket-id">#{ticket.number}</td>
      <td><button className="ticket-open" onClick={()=>onOpen?.(ticket)}>{ticket.title}</button></td>
      <td>{ticket.object_name||"—"}</td>
      <td><span className={"status "+(statusTone[ticket.status]||"gray")}>{statusNames[ticket.status]||ticket.status}</span></td>
      <td>{ticket.assignee_name||"Не назначен"}</td>
      <td>{ticket.deadline_at?new Date(ticket.deadline_at).toLocaleString("ru-RU",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}):"—"}</td>
      <td><div className="ticket-row-actions">
        {ticket.status==="new"&&!ticket.assignee_name&&onClaim&&<button className="claim-button" onClick={()=>onClaim(ticket.id)}>Принять</button>}
        {onOpen&&<button className="claim-button" onClick={()=>onOpen(ticket)}>Открыть</button>}
      </div></td>
    </tr>)}{rows.length===0&&<tr className="table-empty-row"><td colSpan={7}><EmptyState text="Пока пусто"/></td></tr>}</tbody>
  </table></div>;
}