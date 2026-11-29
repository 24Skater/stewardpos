import { useState } from 'react';
import { CheckCircle2, ShieldAlert } from 'lucide-react';
import PinPad from './PinPad';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { usePunch } from '@/hooks/queries/useTimeClock';
import { getErrorMessage } from '@/lib/errors';
import type { PunchAction } from '@/lib/api';

/**
 * Clock in, clock out and breaks from the lock screen. Like signing on to a till, it needs no
 * session: the terminal's register token plus the person's PIN say who and where. Server messages
 * (already clocked in, not on a break, PIN locked) are shown as sent; they are written for this screen.
 */

const ACTIONS: Array<{ action: PunchAction; label: string; done: string }> = [
  { action: 'clock-in', label: 'Clock in', done: 'clocked in' },
  { action: 'clock-out', label: 'Clock out', done: 'clocked out' },
  { action: 'break-start', label: 'Start break', done: 'on break' },
  { action: 'break-end', label: 'End break', done: 'back from break' },
];

interface TimeClockPunchProps {
  pinLength?: number;
}

export default function TimeClockPunch({ pinLength }: TimeClockPunchProps) {
  const [action, setAction] = useState<PunchAction>('clock-in');
  const [eventLabel, setEventLabel] = useState('');
  const [isVolunteer, setIsVolunteer] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const punch = usePunch();

  const handleSubmit = async (pin: string) => {
    setResult(null);
    const current = ACTIONS.find((a) => a.action === action);
    try {
      const response = await punch.mutateAsync({
        action,
        body: {
          pin,
          ...(action === 'clock-in' && eventLabel.trim() ? { eventLabel: eventLabel.trim() } : {}),
          ...(action === 'clock-in' && isVolunteer ? { isVolunteer: true } : {}),
        },
      });
      setResult({ ok: true, message: `${response.name} is ${current?.done}.` });
    } catch (error) {
      setResult({ ok: false, message: getErrorMessage(error, 'Could not record that punch. Try again.') });
    }
  };

  return (
    <div className="flex flex-col items-center gap-4">
      <div role="group" aria-label="Punch type" className="grid grid-cols-2 gap-2">
        {ACTIONS.map((a) => (
          <Button
            key={a.action}
            type="button"
            variant={action === a.action ? 'default' : 'outline'}
            aria-pressed={action === a.action}
            className="h-12"
            onClick={() => {
              setAction(a.action);
              setResult(null);
            }}
          >
            {a.label}
          </Button>
        ))}
      </div>

      {action === 'clock-in' && (
        <div className="flex w-full max-w-sm flex-col gap-2">
          <Label htmlFor="time-clock-event">Event (optional)</Label>
          <Input id="time-clock-event" value={eventLabel} maxLength={100} onChange={(e) => setEventLabel(e.target.value)} />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={isVolunteer} onChange={(e) => setIsVolunteer(e.target.checked)} />
            Volunteer hours
          </label>
        </div>
      )}

      <PinPad expectedLength={pinLength} onSubmit={handleSubmit} submitting={punch.isPending} />

      {result && (
        <div
          role={result.ok ? 'status' : 'alert'}
          className={`flex max-w-sm items-start gap-2 rounded-md px-3 py-2 text-sm ${
            result.ok ? 'bg-muted text-foreground' : 'bg-destructive/10 text-destructive'
          }`}
        >
          {result.ok ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span>{result.message}</span>
        </div>
      )}
    </div>
  );
}
