import { ClipboardList, type LucideIcon } from "lucide-react";

type EmptyStateProps = {
  text:string;
  icon?:LucideIcon;
};

export function EmptyState({text,icon:Icon=ClipboardList}:EmptyStateProps) {
  return <div className="empty-state"><Icon aria-hidden="true"/><span>{text}</span></div>;
}