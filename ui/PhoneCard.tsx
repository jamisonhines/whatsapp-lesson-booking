// The Settings tab's "On your phone" card: a QR code and a link to the page that puts Lessons on a
// phone's home screen (src/phone.ts). Nothing to save here.
import { useEffect, useMemo, useState } from "react";
import { encode } from "uqr";
import type { Rpc } from "../app";
import type { PhoneLink } from "../src/phone";
import { useCopy } from "./CalendarButtons";
import { I } from "./icons";

function Qr({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const { data, size } = encode(text, { border: 0 });
    return { size, path: data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : []))).join("") };
  }, [text]);
  return (
    <svg className="qr" role="img" aria-label="QR code with the link" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges">
      <path d={path} />
    </svg>
  );
}

export function PhoneCard({ rpc }: { rpc: Rpc }) {
  const [link, setLink] = useState<PhoneLink | null>(null);
  const [copy, write] = useCopy();
  useEffect(() => {
    let here = true;
    rpc.call("phone_link", null).then(
      (out) => here && setLink(out as PhoneLink),
      () => here && setLink({ url: null, why: "unknown" }),
    );
    return () => {
      here = false;
    };
  }, [rpc]);
  return (
    <section className="card" aria-label="On your phone">
      <h3>On your phone</h3>
      {link === null ? (
        <p className="quiet">Loading...</p>
      ) : link.url === null ? (
        <p className="quiet">{link.why === "off" ? "Turn on Remote access in bb's settings first. Then your link is here." : "Couldn't get your link from bb. Open Settings again to retry."}</p>
      ) : (
        <>
          <div className="phone">
            <Qr text={link.url} />
            <p>
              Scan it with your phone, then tap <b>Add to home screen</b>.
            </p>
          </div>
          <button type="button" className="b go" onClick={() => void write(link.url)}>
            <I.copy />
            <span aria-live="polite">{copy === "copied" ? "Copied" : copy === "failed" ? "Couldn't copy" : "Copy link"}</span>
          </button>
        </>
      )}
    </section>
  );
}
