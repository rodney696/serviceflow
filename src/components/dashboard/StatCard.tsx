import type { LucideIcon } from "lucide-react";

type StatCardProps = {
  icon:LucideIcon;
  label:string;
  value:string;
  change:string;
  tone:string;
};

export function StatCard({icon:Icon,label,value,change,tone}:StatCardProps) {
  return <div className={"stat-card "+tone}>
    <div className="stat-icon"><Icon size={20}/></div>
    <div className="stat-info"><span>{label}</span><b>{value}</b><small>{change}</small></div>
  </div>;
}