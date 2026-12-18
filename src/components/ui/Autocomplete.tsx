import { useId, useMemo, useState, type ChangeEvent, type KeyboardEvent } from "react";

export type AutocompleteOption = { label: string; value: string; detail?: string };

type Props = {
  value: string;
  options: AutocompleteOption[];
  onChange: (value: string) => void;
  onSelect?: (option: AutocompleteOption) => void;
  placeholder?: string;
  required?: boolean;
  minLength?: number;
  multiline?: boolean;
  rows?: number;
  id?: string;
};

export function Autocomplete({
  value, options, onChange, onSelect, placeholder, required, minLength,
  multiline = false, rows = 3, id
}: Props) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const normalized = value.trim().toLocaleLowerCase("ru-RU");
  const matches = useMemo(() => {
    if (!normalized) return options.slice(0, 7);
    return options
      .filter(option => option.label.toLocaleLowerCase("ru-RU").includes(normalized))
      .sort((a, b) => {
        const aPrefix = a.label.toLocaleLowerCase("ru-RU").startsWith(normalized) ? 0 : 1;
        const bPrefix = b.label.toLocaleLowerCase("ru-RU").startsWith(normalized) ? 0 : 1;
        return aPrefix - bPrefix || a.label.localeCompare(b.label, "ru");
      })
      .slice(0, 7);
  }, [options, normalized]);

  function choose(option: AutocompleteOption) {
    onChange(option.label);
    onSelect?.(option);
    setOpen(false);
    setActive(0);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (!open || matches.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive(index => (index + 1) % matches.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(index => (index - 1 + matches.length) % matches.length);
    } else if (event.key === "Enter" && matches[active]) {
      event.preventDefault();
      choose(matches[active]);
    } else if (event.key === "Escape") {
      setOpen(false);
    }
  }

  const shared = {
    id,
    value,
    required,
    minLength,
    placeholder,
    autoComplete: "off" as const,
    role: "combobox" as const,
    "aria-autocomplete": "list" as const,
    "aria-expanded": open && matches.length > 0,
    "aria-controls": open && matches.length > 0 ? listId : undefined,
    "aria-activedescendant": open && matches[active] ? `${listId}-option-${active}` : undefined,
    onFocus: () => setOpen(true),
    onBlur: () => setOpen(false),
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      onChange(event.target.value);
      setActive(0);
      setOpen(true);
    },
    onKeyDown: handleKeyDown
  };

  return <div className="sf-autocomplete">
    {multiline ? <textarea {...shared} rows={rows}/> : <input {...shared}/>}
    {open && matches.length > 0 && <div id={listId} className="sf-autocomplete-list" role="listbox">
      {matches.map((option, index) => <button
        type="button"
        id={`${listId}-option-${index}`}
        role="option"
        aria-selected={index === active}
        className={index === active ? "sf-autocomplete-option is-active" : "sf-autocomplete-option"}
        key={option.value}
        onMouseEnter={() => setActive(index)}
        onMouseDown={event => event.preventDefault()}
        onClick={() => choose(option)}
      >
        <span>{option.label}</span>
        {option.detail && <small>{option.detail}</small>}
      </button>)}
    </div>}
  </div>;
}
