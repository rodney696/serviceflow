import { ArrowUpRight, MapPin } from "lucide-react";

type ObjectRowProps = {
  name:string;
  address:string;
  notes?:string;
  onClick?:()=>void;
};

export function ObjectRow({name,address,notes,onClick}:ObjectRowProps) {
  return <button type="button" className="object-row object-row-button" onClick={onClick}>
    <span className="object-thumb">{name.slice(0,1).toUpperCase()}</span>
    <span className="object-copy"><b>{name}</b><span><MapPin size={12}/>{address}{notes?" · "+notes:""}</span></span>
    <ArrowUpRight size={15}/>
  </button>;
}