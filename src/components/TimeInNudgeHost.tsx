/**
 * "You haven't clocked in today" — the once-a-day pop-up a Technician / Tech
 * Manager sees the first time they change a ticket on a workday before
 * clocking in (see src/lib/timeInNudge.ts). Mounted once at the app root,
 * web and mobile. It never blocks: both buttons let the change go ahead;
 * "Clock in now" also points them at their time clock (the web header's Time
 * In button flashes, the mobile app opens Timecard). Answered once a day per
 * device; never shown again that day once they've clocked in, nor on a rest
 * day / leave / holiday, nor to anyone else.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Clock } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { nowInTimezone } from "@/lib/attendanceGrace";
import { formatTimeIn, OPEN_TIME_CLOCK_EVENT, registerTimeInNudge } from "@/lib/timeInNudge";
import { getTimeInNudgeStatus } from "@/lib/supabase/timeInNudgeStatus";

const doneKey = (profileId: string, dateISO: string) => `ahs.timeInNudge.${profileId}.${dateISO}`;
const isDone = (key: string) => {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
};
const markDone = (key: string) => {
  try {
    localStorage.setItem(key, "1");
  } catch {
    // Private mode etc. — worst case the pop-up can show again on this device.
  }
};

export function TimeInNudgeHost() {
  const { uid, ready } = useAuth();
  const [open, setOpen] = useState<{ timeIn: string } | null>(null);
  const resolver = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!ready || !uid) {
      registerTimeInNudge(null);
      return;
    }
    // Who and which clock, once known — lets later ticket changes skip the lookup.
    let known: { profileId: string; timeZone: string } | null = null;
    let inflight: Promise<void> | null = null;

    const run = async () => {
      const status = await getTimeInNudgeStatus(uid).catch(() => null);
      if (!status) return;
      known = { profileId: status.profileId, timeZone: status.timeZone };
      const key = doneKey(status.profileId, status.dateISO);
      if (isDone(key)) return;
      if (!status.show) {
        if (status.doneForToday) markDone(key);
        return;
      }
      markDone(key);
      await new Promise<void>((resolve) => {
        resolver.current = resolve;
        setOpen({ timeIn: formatTimeIn(status.requiredCheckIn) });
      });
    };

    registerTimeInNudge(async () => {
      if (known && isDone(doneKey(known.profileId, nowInTimezone(known.timeZone).dateISO))) return;
      // Several writes from one save share one check / one pop-up.
      if (inflight) return inflight;
      inflight = run().finally(() => {
        inflight = null;
      });
      return inflight;
    });
    return () => {
      registerTimeInNudge(null);
      resolver.current?.(); // never leave a ticket change waiting
      resolver.current = null;
      setOpen(null);
    };
  }, [ready, uid]);

  const finish = (clockInNow: boolean) => {
    resolver.current?.();
    resolver.current = null;
    setOpen(null);
    if (clockInNow) setTimeout(() => window.dispatchEvent(new Event(OPEN_TIME_CLOCK_EVENT)), 0);
  };

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center bg-black/70 p-3"
      onClick={() => finish(false)}
      onKeyDown={(e) => {
        if (e.key === "Escape") finish(false);
      }}
    >
      <div role="dialog" aria-modal="true" aria-label="You haven't clocked in today" className="w-full max-w-sm rounded-xl border border-white/10 bg-slate-900 p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-2 flex items-center gap-2">
          <Clock className="h-5 w-5 text-amber-300" />
          <h2 className="text-base font-bold text-white">You haven't clocked in today</h2>
        </div>
        <p className="mb-4 text-sm text-slate-300">
          Your Time In is <b className="text-white">{open.timeIn}</b>. Your change to this ticket will still be saved.
        </p>
        <div className="flex flex-col gap-2">
          <button type="button" autoFocus onClick={() => finish(true)} className="rounded-lg bg-green-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-500">
            Clock in now
          </button>
          <button type="button" onClick={() => finish(false)} className="rounded-lg border border-white/15 px-4 py-2.5 text-sm font-semibold text-slate-200 hover:bg-white/5">
            Continue without clocking in
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
