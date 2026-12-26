// A number's WhatsApp photo for an avatar: asked once per number per page
// load (the server keeps it an hour), null until it comes or when none.
import { useEffect, useState } from "react";
import type { Rpc } from "../app";

const asked = new Map<string, Promise<string | null>>();

/** Tests only: forget every photo asked for. */
export const forgetPhotos = () => asked.clear();

export function usePhoto(rpc: Rpc | undefined, whatsapp: string | null): string | null {
  const [photo, setPhoto] = useState<string | null>(null);
  useEffect(() => {
    setPhoto(null);
    if (rpc === undefined || whatsapp === null || whatsapp.trim() === "") return;
    let p = asked.get(whatsapp);
    if (p === undefined) {
      p = rpc
        .call("photo_get", { phone: whatsapp })
        .then((out) => (out as { photo: string | null } | null)?.photo ?? null)
        .catch(() => null);
      asked.set(whatsapp, p);
    }
    let live = true;
    void p.then((v) => {
      if (live) setPhoto(v);
    });
    return () => {
      live = false;
    };
  }, [rpc, whatsapp]);
  return photo;
}
