import { ArrowUpRight, MapPin } from "lucide-react";

type ObjectRowProps = {
  name:string;
  address:string;
  notes?:string;
  onClick?:()=>void;
};

export function ObjectRow({name,address,notes,onClick}:ObjectRowProps) {
  return <button type="button" className="object-row object-row-button" onClick={onClick}>
    <div className="object-thumb">{name.slice(0,1).toUpperCase()}</div>
    <div className="object-copy"><b>{name}</b><span><MapPin size={12}/>{address}{notes?" · "+notes:""}</span></div>
    <ArrowUpRight size={15}/>
  </button>;
}