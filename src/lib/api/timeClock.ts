import { apiClient } from '../api-client';
import { qs } from './qs';

/** Instants are ISO UTC strings; show them in the store timezone (`HoursResponse.range.timezone`). */
export interface TimeBreak {
  id: string;
  startAt: string;
  endAt: string | null;
}

export interface TimeEntry {
  id: string;
  userId: string;
  userName: string | null;
  clockInAt: string;
  clockOutAt: string | null;
  registerShiftId: string | null;
  eventLabel: string | null;
  isVolunteer: boolean;
  /** Closed by the system because the punch was forgotten; worth a review. */
  autoClosed: boolean;
  breaks: TimeBreak[];
  workedMinutes: number;
  breakMinutes: number;
}

export interface WeekHours {
  weekStart: string;
  minutes: number;
  overtimeMinutes: number;
}

export interface PersonHours {
  userId: string;
  userName: string | null;
  minutes: number;
  overtimeMinutes: number;
  overtime: boolean;
  weeks: WeekHours[];
}

export interface HoursResponse {
  range: { from: string; to: string; timezone: string };
  overtimeHoursPerWeek: number | null;
  entries: TimeEntry[];
  people: PersonHours[];
}

export type PunchAction = 'clock-in' | 'clock-out' | 'break-start' | 'break-end';

export interface PunchRequest {
  pin: string;
  eventLabel?: string;
  isVolunteer?: boolean;
}

export interface PunchResponse {
  name: string;
  entry: TimeEntry;
}

/** `YYYY-MM-DD` dates in the store timezone; the server widens them to whole Monday-start weeks. */
export interface TimeClockQuery {
  userId?: string;
  from?: string;
  to?: string;
}

export interface EditEntryRequest {
  clockInAt?: string;
  clockOutAt?: string;
  reason: string;
  supervisorPin: string;
}

const BASE = '/api/time-clock';

/** Time clock (`backend/src/api/routes/timeClock.ts`). Punches use the register token plus a PIN, not a session. */
export const timeClockApi = {
  punch: (action: PunchAction, body: PunchRequest) => apiClient.post<PunchResponse>(`${BASE}/${action}`, body),
  entries: (query?: TimeClockQuery) => apiClient.get<HoursResponse>(`${BASE}/entries${qs(query)}`),
  editEntry: (id: string, body: EditEntryRequest) => apiClient.patch<TimeEntry>(`${BASE}/entries/${id}`, body),
};
