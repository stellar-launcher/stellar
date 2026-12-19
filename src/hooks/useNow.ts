import { useEffect, useState } from "react";

/** The time now, renewed every minute, so a page left open over midnight knows it's another day. */
export function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}
