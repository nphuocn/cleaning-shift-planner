/**
 * Seed data for the in-browser demo backend.
 *
 * This is a deliberate port of backend/src/Demo/Seeder.php: same fictional
 * company, same staff, same contracts, same engineered scenarios. Keeping the
 * two in step by hand is the price of a hosted demo that needs no server -
 * see the "Known limitations" section of the README.
 */

import type { AbsenceReason, Role, ShiftStatus } from '../types';

export const DEMO_PASSWORD = 'demo1234';

export interface DbUser {
  id: number;
  full_name: string;
  email: string;
  role: Role;
  phone: string;
  weekly_max_hours: number;
  home_city: string;
  is_active: boolean;
  skills: string[];
}

export interface DbSite {
  id: number;
  name: string;
  address: string;
  city: string;
  travel_zone: string;
  access_info: string;
  contact_name: string;
  contact_phone: string;
  is_active: boolean;
  required_skills: string[];
  task_template: string[];
}

export interface DbTask {
  id: number;
  label: string;
  is_done: boolean;
  done_at: string | null;
}

export interface DbShift {
  id: number;
  site_id: number;
  assigned_user_id: number | null;
  starts_at: string;
  ends_at: string;
  status: ShiftStatus;
  instructions: string | null;
  needs_attention: boolean;
  skill_override: boolean;
  hours_override: boolean;
  checked_in_at: string | null;
  checked_out_at: string | null;
  completion_note: string | null;
  cancel_reason: string | null;
  version: number;
  tasks: DbTask[];
}

export interface DbAbsence {
  id: number;
  user_id: number;
  reason: AbsenceReason;
  starts_at: string;
  ends_at: string;
  status: 'active' | 'cancelled';
  note: string | null;
  created_by: number | null;
  created_at: string;
}

export interface DbAudit {
  id: number;
  entity_type: string;
  entity_id: number | null;
  action: string;
  actor_user_id: number | null;
  actor_label: string | null;
  summary: string;
  payload: Record<string, unknown> | null;
  created_at: string;
}

export interface DbOutbox {
  id: number;
  recipient_user_id: number | null;
  recipient_label: string;
  channel: 'sms' | 'email' | 'push';
  subject: string;
  body: string;
  shift_id: number | null;
  created_at: string;
}

export interface Db {
  seededOn: string;
  seq: number;
  skills: Array<{ id: number; code: string; name: string }>;
  users: DbUser[];
  sites: DbSite[];
  shifts: DbShift[];
  absences: DbAbsence[];
  audit: DbAudit[];
  outbox: DbOutbox[];
}

// ---------------------------------------------------------------------
// date helpers - everything is kept as local "YYYY-MM-DD HH:MM:SS" strings,
// exactly like the MySQL DATETIME columns, so no timezone shifts creep in.
// ---------------------------------------------------------------------

const pad = (n: number): string => String(n).padStart(2, '0');

export function fmt(date: Date): string {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

export function fmtDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Parses the API's datetime (and HTML datetime-local) forms as local time. */
export function parse(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (match) {
    return new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6] ?? '0'),
    );
  }
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (dateOnly) {
    return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 0, 0, 0);
  }
  return new Date(NaN);
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function startOfDay(date: Date): Date {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
}

/** ISO weekday, 1 = Monday ... 7 = Sunday. */
export function isoWeekday(date: Date): number {
  const day = date.getDay();
  return day === 0 ? 7 : day;
}

export function mondayOf(date: Date): Date {
  return startOfDay(addDays(date, -(isoWeekday(date) - 1)));
}

/** Tomorrow, skipped forward to Monday when it lands on a weekend. */
export function showcaseDay(now: Date = new Date()): Date {
  let day = startOfDay(addDays(now, 1));
  while (isoWeekday(day) > 5) {
    day = addDays(day, 1);
  }
  return day;
}

// ---------------------------------------------------------------------
// the fictional company
// ---------------------------------------------------------------------

const SKILLS: Array<{ code: string; name: string }> = [
  { code: 'hygiene_passport', name: 'Hygiene passport' },
  { code: 'biohazard', name: 'Clinical / biohazard waste' },
  { code: 'floor_machine', name: 'Floor machine licence' },
  { code: 'alarm_code', name: 'Alarm and key handling' },
  { code: 'window_work', name: 'Window work at height' },
];

interface SiteSeed extends Omit<DbSite, 'id' | 'is_active'> {
  key: string;
}

const SITES: SiteSeed[] = [
  {
    key: 'aurora',
    name: 'Aurora Office Park',
    address: 'Valonkatu 12',
    city: 'Tampere',
    travel_zone: 'central',
    access_info: 'Key safe by the loading bay, code from the planner',
    contact_name: 'Riikka Aalto',
    contact_phone: '+358 40 000 0101',
    required_skills: [],
    task_template: ['Entrance and lobby floors', 'Desks and meeting rooms', 'Washrooms', 'Kitchen and dishwasher', 'Waste and recycling'],
  },
  {
    key: 'birch',
    name: 'Birch Lane Dental',
    address: 'Koivukuja 3',
    city: 'Tampere',
    travel_zone: 'north',
    access_info: 'Staff entrance, badge required',
    contact_name: 'Dr. Olli Rinne',
    contact_phone: '+358 40 000 0102',
    required_skills: ['hygiene_passport'],
    task_template: ['Treatment rooms (disinfect)', 'Waiting room', 'Washrooms', 'Instrument area wipe-down', 'Clinical waste out'],
  },
  {
    key: 'harbour',
    name: 'Harbour View Hotel',
    address: 'Satamatie 8',
    city: 'Tampere',
    travel_zone: 'harbour',
    access_info: 'Report to night reception on arrival',
    contact_name: 'Jari Kallio',
    contact_phone: '+358 40 000 0103',
    required_skills: ['floor_machine'],
    task_template: ['Lobby and reception', 'Lifts and stairwells', 'Public washrooms', 'Breakfast area', 'Machine-scrub corridor floors'],
  },
  {
    key: 'northside',
    name: 'Northside Primary School',
    address: 'Pohjoiskatu 44',
    city: 'Tampere',
    travel_zone: 'north',
    access_info: 'Caretaker opens at 15:45',
    contact_name: 'Eeva Salminen',
    contact_phone: '+358 40 000 0104',
    required_skills: [],
    task_template: ['Classrooms 1-6', 'Corridors and lockers', 'Washrooms', 'Gym hall', 'Waste out'],
  },
  {
    key: 'lakeside',
    name: 'Lakeside Gym',
    address: 'Rantapolku 5',
    city: 'Tampere',
    travel_zone: 'west',
    access_info: 'Last customer out at 20:00, alarm on exit',
    contact_name: 'Teemu Haka',
    contact_phone: '+358 40 000 0105',
    required_skills: ['floor_machine'],
    task_template: ['Changing rooms', 'Showers (disinfect)', 'Gym floor and equipment wipe', 'Mirrors and glass', 'Waste out'],
  },
  {
    key: 'riverside',
    name: 'Riverside Medical Centre',
    address: 'Jokirannantie 21',
    city: 'Tampere',
    travel_zone: 'central',
    access_info: 'Side door B, clinical waste route via basement',
    contact_name: 'Dr. Maria Pohja',
    contact_phone: '+358 40 000 0106',
    required_skills: ['hygiene_passport', 'biohazard'],
    task_template: ['Consultation rooms (disinfect)', 'Reception and waiting area', 'Washrooms', 'Clinical waste handling', 'Floor disinfection'],
  },
  {
    key: 'granite',
    name: 'Granite Tower Offices',
    address: 'Graniittikatu 1',
    city: 'Tampere',
    travel_zone: 'central',
    access_info: 'Alarm must be set on exit - code holders only',
    contact_name: 'Sami Vuori',
    contact_phone: '+358 40 000 0107',
    required_skills: ['alarm_code'],
    task_template: ['Floors 1-3 offices', 'Meeting rooms', 'Washrooms', 'Kitchenettes', 'Set alarm on exit'],
  },
  {
    key: 'meadow',
    name: 'Meadow Daycare',
    address: 'Niittytie 9',
    city: 'Tampere',
    travel_zone: 'west',
    access_info: 'Gate code changes monthly, ask the planner',
    contact_name: 'Paula Niemi',
    contact_phone: '+358 40 000 0108',
    required_skills: ['hygiene_passport'],
    task_template: ['Play rooms', 'Nap room', 'Child washrooms', 'Kitchen area', 'Toy surface disinfection'],
  },
  {
    key: 'station',
    name: 'Station Road Retail',
    address: 'Asemakatu 30',
    city: 'Tampere',
    travel_zone: 'central',
    access_info: 'Staff door at the rear, after closing only',
    contact_name: 'Heidi Lampi',
    contact_phone: '+358 40 000 0109',
    required_skills: [],
    task_template: ['Shop floor', 'Fitting rooms', 'Staff room', 'Washrooms', 'Waste and cardboard'],
  },
  {
    key: 'willow',
    name: 'Willow Care Home',
    address: 'Pajutie 6',
    city: 'Tampere',
    travel_zone: 'north',
    access_info: 'Quiet hours before 08:00, residents sleeping',
    contact_name: 'Anneli Hakala',
    contact_phone: '+358 40 000 0110',
    required_skills: ['hygiene_passport', 'biohazard'],
    task_template: ['Resident rooms (common areas)', 'Dining room', 'Washrooms and bathing room', 'Laundry area', 'Clinical waste out'],
  },
];

interface StaffSeed {
  key: string;
  name: string;
  role: Role;
  hours: number;
  city: string;
  phone: string;
  skills: string[];
  active?: boolean;
}

const STAFF: StaffSeed[] = [
  { key: 'hanna', name: 'Hanna Koskinen', role: 'supervisor', hours: 38, city: 'Tampere', phone: '+358 40 000 0201', skills: ['hygiene_passport', 'alarm_code'] },
  { key: 'petri', name: 'Petri Rantala', role: 'supervisor', hours: 38, city: 'Tampere', phone: '+358 40 000 0202', skills: ['alarm_code'] },
  { key: 'aino', name: 'Aino Virtanen', role: 'cleaner', hours: 38, city: 'Tampere', phone: '+358 40 000 0301', skills: ['hygiene_passport', 'alarm_code'] },
  { key: 'mikko', name: 'Mikko Laine', role: 'cleaner', hours: 38, city: 'Tampere', phone: '+358 40 000 0302', skills: ['floor_machine', 'alarm_code'] },
  { key: 'satu', name: 'Satu Korhonen', role: 'cleaner', hours: 30, city: 'Nokia', phone: '+358 40 000 0303', skills: ['hygiene_passport', 'biohazard'] },
  { key: 'jonas', name: 'Jonas Berg', role: 'cleaner', hours: 38, city: 'Tampere', phone: '+358 40 000 0304', skills: ['floor_machine', 'window_work'] },
  { key: 'elina', name: 'Elina Makinen', role: 'cleaner', hours: 20, city: 'Pirkkala', phone: '+358 40 000 0305', skills: ['hygiene_passport'] },
  { key: 'pavel', name: 'Pavel Novak', role: 'cleaner', hours: 38, city: 'Tampere', phone: '+358 40 000 0306', skills: ['alarm_code', 'floor_machine'] },
  { key: 'leila', name: 'Leila Hassan', role: 'cleaner', hours: 25, city: 'Tampere', phone: '+358 40 000 0307', skills: ['hygiene_passport', 'biohazard', 'alarm_code'] },
  { key: 'tomas', name: 'Tomas Nieminen', role: 'cleaner', hours: 38, city: 'Ylojarvi', phone: '+358 40 000 0308', skills: ['window_work'] },
  { key: 'marju', name: 'Marju Tamm', role: 'cleaner', hours: 30, city: 'Tampere', phone: '+358 40 000 0309', skills: ['hygiene_passport', 'alarm_code'] },
  { key: 'oskar', name: 'Oskar Lind', role: 'cleaner', hours: 15, city: 'Tampere', phone: '+358 40 000 0310', skills: [] },
  { key: 'ritva', name: 'Ritva Salo', role: 'cleaner', hours: 38, city: 'Tampere', phone: '+358 40 000 0311', skills: ['hygiene_passport', 'biohazard', 'floor_machine', 'alarm_code'] },
  { key: 'dmitri', name: 'Dmitri Volkov', role: 'cleaner', hours: 38, city: 'Tampere', phone: '+358 40 000 0312', skills: ['floor_machine', 'window_work', 'alarm_code'] },
  { key: 'veera', name: 'Veera Laakso', role: 'cleaner', hours: 38, city: 'Tampere', phone: '+358 40 000 0313', skills: ['hygiene_passport'], active: false },
];

/** [site, ISO weekdays, start time, minutes, cleaner] */
const CONTRACTS: Array<[string, number[], string, number, string]> = [
  ['aurora', [1, 3, 5], '17:00', 180, 'aino'],
  ['aurora', [2, 4], '17:00', 180, 'marju'],
  ['aurora', [6], '10:00', 300, 'pavel'],
  ['birch', [1, 2, 3, 4, 5], '07:00', 240, 'leila'],
  ['harbour', [1, 2, 3, 4, 5], '06:00', 240, 'dmitri'],
  ['harbour', [6], '06:00', 240, 'oskar'],
  ['northside', [1, 3, 5], '16:00', 180, 'oskar'],
  ['northside', [2, 4], '16:00', 180, 'tomas'],
  ['lakeside', [2, 4, 6], '20:00', 120, 'mikko'],
  ['riverside', [1, 2, 3, 4, 5], '08:00', 180, 'ritva'],
  ['granite', [1, 2, 3, 4, 5], '13:00', 180, 'ritva'],
  ['meadow', [1, 2, 3, 4, 5], '18:00', 120, 'elina'],
  ['station', [1, 2, 3, 4, 5], '21:00', 120, 'jonas'],
  ['station', [6], '10:00', 180, 'pavel'],
  ['willow', [1, 2, 3, 4, 5], '08:00', 240, 'satu'],
];

/** Builds a complete, self-consistent demo database anchored on `now`. */
export function buildDemoDb(now: Date = new Date()): Db {
  let seq = 0;
  const nextId = (): number => ++seq;

  const skills = SKILLS.map((skill) => ({ id: nextId(), ...skill }));

  const userByKey = new Map<string, DbUser>();
  const users: DbUser[] = STAFF.map((person) => {
    const user: DbUser = {
      id: nextId(),
      full_name: person.name,
      email: `${person.key}@cleanshift.example`,
      role: person.role,
      phone: person.phone,
      weekly_max_hours: person.hours,
      home_city: person.city,
      is_active: person.active !== false,
      skills: person.skills,
    };
    userByKey.set(person.key, user);
    return user;
  });

  const siteByKey = new Map<string, DbSite>();
  const sites: DbSite[] = SITES.map((site) => {
    const { key, ...rest } = site;
    const record: DbSite = { id: nextId(), is_active: true, ...rest };
    siteByKey.set(key, record);
    return record;
  });

  const shifts: DbShift[] = [];
  const shiftIndex = new Map<string, DbShift>();
  const thisMonday = mondayOf(now);

  for (const weekOffset of [-7, 0, 7]) {
    const weekStart = addDays(thisMonday, weekOffset);

    for (const [siteKey, weekdays, startTime, minutes, cleanerKey] of CONTRACTS) {
      const site = siteByKey.get(siteKey);
      const cleaner = userByKey.get(cleanerKey);
      if (!site || !cleaner) continue;

      for (const weekday of weekdays) {
        const [hour, minute] = startTime.split(':').map(Number);
        const startsAt = new Date(addDays(weekStart, weekday - 1));
        startsAt.setHours(hour ?? 0, minute ?? 0, 0, 0);
        const endsAt = addMinutes(startsAt, minutes);

        const isPast = endsAt.getTime() <= now.getTime();
        const isRunning = startsAt.getTime() <= now.getTime() && endsAt.getTime() > now.getTime();

        const index = shifts.length;
        const jitter = ((index * 7) % 9) - 2;

        const shift: DbShift = {
          id: nextId(),
          site_id: site.id,
          assigned_user_id: cleaner.id,
          starts_at: fmt(startsAt),
          ends_at: fmt(endsAt),
          status: isPast ? 'completed' : isRunning ? 'in_progress' : 'assigned',
          instructions: null,
          needs_attention: false,
          skill_override: false,
          hours_override: false,
          checked_in_at: isPast || isRunning ? fmt(addMinutes(startsAt, jitter)) : null,
          checked_out_at: isPast ? fmt(addMinutes(endsAt, -((index * 3) % 7))) : null,
          completion_note: null,
          cancel_reason: null,
          version: 1,
          tasks: site.task_template.map((label, i) => {
            const done = isPast || (isRunning && i < 2);
            return {
              id: nextId(),
              label,
              is_done: done,
              done_at: done ? fmt(addMinutes(startsAt, 10 + i * 12)) : null,
            };
          }),
        };

        shifts.push(shift);
        shiftIndex.set(`${siteKey}|${fmtDate(startsAt)}`, shift);
      }
    }
  }

  // --- engineered "real life happened" states -------------------------
  const lastWeek = addDays(thisMonday, -7);

  const missed = shiftIndex.get(`lakeside|${fmtDate(addDays(lastWeek, 3))}`);
  if (missed) {
    missed.status = 'missed';
    missed.needs_attention = true;
    missed.checked_in_at = null;
    missed.checked_out_at = null;
    missed.completion_note = 'No check-in recorded. Customer called to complain.';
    missed.tasks.forEach((task) => {
      task.is_done = false;
      task.done_at = null;
    });
  }

  const partial = shiftIndex.get(`station|${fmtDate(addDays(lastWeek, 2))}`);
  if (partial) {
    partial.needs_attention = true;
    partial.completion_note = 'Fitting rooms still full of stock at closing - could not reach the floor.';
    const blocked = partial.tasks.find((task) => task.label === 'Fitting rooms');
    if (blocked) {
      blocked.is_done = false;
      blocked.done_at = null;
    }
  }

  let openDay = addDays(showcaseDay(now), 1);
  while (isoWeekday(openDay) > 5) {
    openDay = addDays(openDay, 1);
  }
  for (const siteKey of ['aurora', 'meadow']) {
    const open = shiftIndex.get(`${siteKey}|${fmtDate(openDay)}`);
    if (open && parse(open.ends_at).getTime() > now.getTime()) {
      open.assigned_user_id = null;
      open.status = 'unassigned';
      open.needs_attention = true;
      open.checked_in_at = null;
      open.checked_out_at = null;
    }
  }

  const showcase = shiftIndex.get(`riverside|${fmtDate(showcaseDay(now))}`);
  if (showcase) {
    showcase.instructions = 'Vaccination clinic running - rooms 2 and 3 must be done last.';
  }

  // --- absences -------------------------------------------------------
  const nextMonday = addDays(thisMonday, 7);
  const today = startOfDay(now);
  const hanna = userByKey.get('hanna');
  const jonas = userByKey.get('jonas');
  const elina = userByKey.get('elina');

  const absences: DbAbsence[] = [];
  if (jonas && hanna) {
    absences.push({
      id: nextId(),
      user_id: jonas.id,
      reason: 'vacation',
      starts_at: fmt(nextMonday),
      ends_at: fmt(addDays(nextMonday, 3)),
      status: 'active',
      note: 'Approved in October',
      created_by: hanna.id,
      created_at: fmt(now),
    });
  }
  if (elina && hanna) {
    absences.push({
      id: nextId(),
      user_id: elina.id,
      reason: 'sick',
      starts_at: fmt(today),
      ends_at: fmt(addDays(today, 1)),
      status: 'active',
      note: 'Called in at 06:10',
      created_by: hanna.id,
      created_at: fmt(now),
    });
  }

  // Nobody may be booked during their own absence - mirrors the live workflow
  // so the seeded plan never starts out breaking its own rules.
  for (const shift of shifts) {
    if (shift.assigned_user_id === null) continue;
    if (shift.status !== 'assigned' && shift.status !== 'in_progress') continue;

    const clash = absences.some(
      (absence) =>
        absence.status === 'active' &&
        absence.user_id === shift.assigned_user_id &&
        parse(shift.starts_at) < parse(absence.ends_at) &&
        parse(shift.ends_at) > parse(absence.starts_at),
    );

    if (clash) {
      shift.assigned_user_id = null;
      shift.status = 'unassigned';
      shift.needs_attention = true;
      shift.checked_in_at = null;
      shift.checked_out_at = null;
    }
  }

  // --- starting activity ----------------------------------------------
  const audit: DbAudit[] = [
    {
      id: nextId(),
      entity_type: 'system',
      entity_id: null,
      action: 'demo.seeded',
      actor_user_id: hanna?.id ?? null,
      actor_label: hanna?.full_name ?? 'system',
      summary: 'Demo dataset generated (fictitious data, no real customers or staff)',
      payload: { source: 'buildDemoDb' },
      created_at: fmt(now),
    },
  ];

  const outbox: DbOutbox[] = [];
  const siteById = new Map(sites.map((site) => [site.id, site]));
  shifts
    .filter((shift) => shift.status === 'unassigned' && parse(shift.ends_at).getTime() > now.getTime())
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
    .slice(0, 5)
    .forEach((shift) => {
      outbox.push({
        id: nextId(),
        recipient_user_id: null,
        recipient_label: 'Planning desk',
        channel: 'push',
        subject: 'Shift needs cover',
        body: `${siteById.get(shift.site_id)?.name ?? 'Site'} on ${shift.starts_at.slice(0, 16)} has no cleaner assigned.`,
        shift_id: shift.id,
        created_at: fmt(now),
      });
    });

  return {
    seededOn: fmtDate(now),
    seq,
    skills,
    users,
    sites,
    shifts,
    absences,
    audit,
    outbox,
  };
}

export const DEMO_ACCOUNTS = [
  { email: 'hanna@cleanshift.example', role: 'supervisor' as Role, name: 'Hanna Koskinen' },
  { email: 'ritva@cleanshift.example', role: 'cleaner' as Role, name: 'Ritva Salo' },
  { email: 'oskar@cleanshift.example', role: 'cleaner' as Role, name: 'Oskar Lind' },
];
