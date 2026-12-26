// A booking's Notes tab: the notes, one per line, and a box to add one.
import { useState } from "react";
import type { BookingEdit } from "./useBookingEdit";

export function NotesTab({ edit }: { edit: BookingEdit }) {
  const { cur, locked, addNote } = edit;
  const [note, setNote] = useState("");
  const noteLines = cur.notes.split("\n").map((l) => l.trim()).filter((l) => l !== "");

  return (
    <div className="tabp">
      <section aria-label="Notes" className="tsec">
        <h2 className="sh">Notes</h2>
        {noteLines.length === 0 ? <p className="quiet">No notes.</p> : null}
        <ul className="nlist">
          {noteLines.map((l, i) => (
            <li key={`${i}-${l}`}>{l.replace(/^- /, "")}</li>
          ))}
        </ul>
        <form
          className="pform"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await addNote(note)) setNote("");
          }}
        >
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note" aria-label="Add a note" disabled={locked} className="inp dark" />
          <button type="submit" disabled={note.trim() === ""} className="b">
            Add
          </button>
        </form>
      </section>
    </div>
  );
}
