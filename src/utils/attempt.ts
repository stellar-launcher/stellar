import { useUi } from "@/stores/ui";

/** Runs something a button asked for and says so when it didn't work, instead of doing nothing. */
export function attempt(p: Promise<unknown>, done?: string) {
  const { toast } = useUi.getState();
  return p.then(
    () => {
      if (done) toast({ title: done, tone: "ok" });
    },
    (e) => toast({ title: (e as Error)?.message ?? String(e), tone: "danger" }),
  );
}
