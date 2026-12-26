// A booking's People tab: the client's number with "Open in WhatsApp", the
// person cards (tap one to edit it), adding someone by name or number, and the
// people no longer on the booking, faded.
import { useState } from "react";
import type { Rpc } from "../app";
import { waLink } from "../src/wa-link";
import { Avatar } from "./bits";
import { PersonCard } from "./PersonCard";
import type { BookingEdit } from "./useBookingEdit";

export function PeopleTab({ edit, rpc }: { edit: BookingEdit; rpc: Rpc }) {
  const { cur, save, addPerson, makeLead, saveEmail } = edit;
  const [openPerson, setOpenPerson] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newPerson, setNewPerson] = useState("");
  const link = waLink(cur.whatsapp);

  return (
    <div className="tabp">
      <section aria-label="Contact" className="card cline">
        {cur.whatsapp === null ? (
          <span className="quiet">no WhatsApp number</span>
        ) : (
          <>
            <span>{cur.whatsapp}</span>
            {link === null ? (
              <span className="quiet">number has no country code</span>
            ) : (
              <a href={link} target="_blank" rel="noopener noreferrer" className="lk">
                Open in WhatsApp ↗
              </a>
            )}
          </>
        )}
      </section>

      <section aria-label="People" className="tsec">
        <h2 className="sh">
          People
          <button type="button" className="plus" onClick={() => setAdding((a) => !a)}>
            + Add
          </button>
        </h2>
        {adding ? (
          <form
            className="pform"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await addPerson(newPerson)) {
                setNewPerson("");
                setAdding(false);
              }
            }}
          >
            <input value={newPerson} onChange={(e) => setNewPerson(e.target.value)} placeholder="Name or WhatsApp number" aria-label="Name or WhatsApp number" className="inp dark" />
            <button type="submit" className="b">
              Add
            </button>
          </form>
        ) : null}
        <div className="cards">
          {cur.guests.map((g, i) => (
            <PersonCard
              key={g.id}
              guest={g}
              rpc={cur.sample ? undefined : rpc}
              isClient={i === 0}
              lessons={cur.slots.filter((s) => s.status !== "cancelled" && s.guests.includes(g.id)).length}
              open={openPerson === g.id}
              onToggle={() => setOpenPerson((o) => (o === g.id ? null : g.id))}
              save={save}
              email={i === 0 ? { value: cur.email, save: saveEmail } : undefined}
              showLead={cur.guests.length + cur.past_guests.length > 1}
              onMakeLead={
                i === 0 || cur.sample
                  ? undefined
                  : () =>
                      void makeLead(g.id).then((ok) => {
                        if (ok) setOpenPerson(null);
                      })
              }
            />
          ))}
        </div>
        {cur.past_guests.length === 0 ? null : (
          <>
            <h3 className="past-h">No longer on this booking</h3>
            <ul aria-label="No longer on this booking" className="cards">
              {cur.past_guests.map((g) => {
                const n = cur.slots.filter((s) => s.status !== "cancelled" && s.guests.includes(g.id)).length;
                return (
                  <li key={g.id} className="pc past opacity-60">
                    <Avatar name={g.name} size="sm" />
                    <span className="pt">
                      <b>{g.name}</b>
                      <small>
                        {g.whatsapp ?? "no WhatsApp number"} · {n} {n === 1 ? "lesson" : "lessons"}
                      </small>
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
