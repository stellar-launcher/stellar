import { useState } from "react";
import { CachedImage } from "./CachedImage";

/** A big picture that glides (cinematic look) or fades to the new one over the old, so it never flashes black. */
export function GlideImage({ id, url, className, thumb }: { id: string | number; url: string | null | undefined; className?: string; thumb?: number }) {
  const [layers, setLayers] = useState([{ id, url }]);
  if (layers[layers.length - 1].id !== id) setLayers([...layers.slice(-1), { id, url }]);
  return (
    <>
      {layers.map((l) => (
        <CachedImage key={l.id} url={l.url} alt="" className={className} thumb={thumb} sweep />
      ))}
    </>
  );
}
