const router = require('express').Router();
const { z } = require('zod');
const { query } = require('../db');
const validate = require('../middleware/validate');
const asyncHandler = require('../utils/asyncHandler');
const { badRequest, forbidden, notFound } = require('../utils/errors');
const { id, posInt, date, session, idParam } = require('../schemas');
const service = require('../services/reservations');

let authMiddleware = null;
try {
  authMiddleware = require('../middleware/auth');
} catch (_) {
  authMiddleware = null;
}

function optionalAuth(req, res, next) {
  if (req.user) return next();
  if (typeof authMiddleware === 'function') {
    return authMiddleware(req, res, (err) => {
      if (err) return next();
      return next();
    });
  }
  return next();
}

const dayCottage = z.object({
  type: z.literal('day_cottage'),
  guest_id: posInt,
  cottage_id: posInt,
  date,
  session,
});

const overnightCottage = z.object({
  type: z.literal('overnight_cottage'),
  guest_id: posInt,
  cottage_id: posInt,
  check_in: date,
  check_out: date,
});

const room = z.object({
  type: z.literal('room'),
  guest_id: posInt,
  room_id: posInt,
  check_in: date,
  check_out: date,
});

const createSchema = z
  .discriminatedUnion('type', [dayCottage, overnightCottage, room], {
    errorMap: () => ({ message: 'type must be day_cottage, overnight_cottage or room' }),
  })
  .superRefine((d, ctx) => {
    if (d.type !== 'day_cottage' && d.check_out <= d.check_in) {
      ctx.addIssue({
        code: 'custom',
        path: ['check_out'],
        message: 'must be after the check-in date',
      });
    }
  });

const listSchema = z.object({
  date: date.optional(),
  status: z.enum(['reserved', 'checked_in', 'checked_out', 'cancelled']).optional(),
  type: z.enum(['day_cottage', 'overnight_cottage', 'room']).optional(),
  guest_id: id.optional(),
});

function toPositiveInt(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : value;
  }
  if (typeof value === 'object' && value !== null) {
    return toPositiveInt(
      value.id ?? value.value ?? value.room_id ?? value.cottage_id ?? value.guest_id
    );
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return value;
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      return parsed > 0 ? parsed : value;
    }
    const match = trimmed.match(/(?:room|cottage|guest|acc)[_-]?(\d+)$/i);
    if (match) {
      const parsed = Number(match[1]);
      if (parsed > 0) return parsed;
    }
  }
  return value;
}

function getEffectiveUser(req) {
  const raw = req?.user;
  if (!raw || typeof raw !== 'object') return null;
  if (raw.user && typeof raw.user === 'object') return raw.user;
  if (raw.data && typeof raw.data === 'object') return raw.data;
  return raw;
}

function getAuthUserId(user) {
  if (!user || typeof user !== 'object') return null;
  const candidate = user.id ?? user.userId ?? user.user_id ?? user.sub ?? null;
  if (candidate === null || candidate === undefined || candidate === '') return null;
  const parsed = Number(candidate);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : candidate;
}

function getNormalizedRole(user) {
  return String(
    user?.role ??
      user?.user_role ??
      user?.userRole ??
      user?.account_type ??
      user?.accountType ??
      ''
  )
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function isStaffOrAdmin(user) {
  const role = getNormalizedRole(user);
  return ['admin', 'administrator', 'staff', 'cashier'].includes(role);
}

async function resolveGuestIdsForUser(authUser) {
  const ids = new Set();
  const userId = getAuthUserId(authUser);

  if (userId) {
    try {
      const byCreator = await query(
        'SELECT DISTINCT guest_id FROM reservations WHERE created_by = $1 AND guest_id IS NOT NULL',
        [userId]
      );
      for (const row of byCreator.rows || []) {
        if (row.guest_id) ids.add(Number(row.guest_id));
      }
    } catch (_) {}
  }

  const email = String(authUser?.email ?? '').trim();
  if (email) {
    try {
      const byEmail = await query(
        'SELECT id FROM guests WHERE LOWER(email) = LOWER($1)',
        [email]
      );
      for (const row of byEmail.rows || []) {
        if (row.id) ids.add(Number(row.id));
      }
    } catch (_) {}
  }

  const fullName = String(
    authUser?.full_name ??
      authUser?.fullName ??
      authUser?.name ??
      authUser?.username ??
      ''
  ).trim();

  if (fullName) {
    try {
      const byName = await query(
        'SELECT id FROM guests WHERE LOWER(full_name) = LOWER($1)',
        [fullName]
      );
      for (const row of byName.rows || []) {
        if (row.id) ids.add(Number(row.id));
      }
    } catch (_) {}
  }

  const phone = String(
    authUser?.phone ??
      authUser?.contact_number ??
      authUser?.contactNumber ??
      ''
  ).trim();

  if (phone) {
    try {
      const byContact = await query(
        'SELECT id FROM guests WHERE contact_number = $1',
        [phone]
      );
      for (const row of byContact.rows || []) {
        if (row.id) ids.add(Number(row.id));
      }
    } catch (err) {
      if (err.code === '42703') {
        try {
          const byPhone = await query('SELECT id FROM guests WHERE phone = $1', [phone]);
          for (const row of byPhone.rows || []) {
            if (row.id) ids.add(Number(row.id));
          }
        } catch (_) {}
      }
    }
  }

  return Array.from(ids).filter((n) => Number.isInteger(n) && n > 0);
}

async function canAccessReservation(reservation, authUser) {
  if (!reservation) return false;
  if (isStaffOrAdmin(authUser)) return true;

  const userId = getAuthUserId(authUser);
  const creatorId =
    reservation.created_by ?? reservation.createdBy ?? reservation.user_id ?? null;

  if (userId && creatorId && String(creatorId) === String(userId)) {
    return true;
  }

  const resGuestId = Number(reservation.guest_id ?? reservation.guestId);
  if (Number.isInteger(resGuestId) && resGuestId > 0) {
    const allowedGuestIds = await resolveGuestIdsForUser(authUser);
    if (allowedGuestIds.includes(resGuestId)) {
      return true;
    }
  }

  return false;
}

async function findGuestByPhone(phone) {
  try {
    const byContact = await query(
      'SELECT id FROM guests WHERE contact_number = $1 LIMIT 1',
      [phone]
    );
    if (byContact.rows[0]) return byContact.rows[0].id;
  } catch (err) {
    if (err.code !== '42703') throw err;
    try {
      const byPhone = await query('SELECT id FROM guests WHERE phone = $1 LIMIT 1', [phone]);
      if (byPhone.rows[0]) return byPhone.rows[0].id;
    } catch (phoneErr) {
      if (phoneErr.code !== '42703') throw phoneErr;
    }
  }
  return null;
}

async function insertGuest(label, phone) {
  if (phone) {
    try {
      const insertedWithContact = await query(
        'INSERT INTO guests (full_name, contact_number) VALUES ($1, $2) RETURNING id',
        [label, phone]
      );
      if (insertedWithContact.rows[0]) return insertedWithContact.rows[0].id;
    } catch (err) {
      if (err.code !== '42703') throw err;
      try {
        const insertedWithPhone = await query(
          'INSERT INTO guests (full_name, phone) VALUES ($1, $2) RETURNING id',
          [label, phone]
        );
        if (insertedWithPhone.rows[0]) return insertedWithPhone.rows[0].id;
      } catch (phoneErr) {
        if (phoneErr.code !== '42703') throw phoneErr;
      }
    }
  }

  const insertedNameOnly = await query(
    'INSERT INTO guests (full_name) VALUES ($1) RETURNING id',
    [label]
  );
  return insertedNameOnly.rows[0]?.id;
}

async function resolveGuestId(body, authUser) {
  if (body.guest_id !== undefined && body.guest_id !== null && body.guest_id !== '') {
    return toPositiveInt(body.guest_id);
  }

  const fullName = String(
    body.guest_name ??
      body.guestName ??
      body.full_name ??
      body.fullName ??
      body.name ??
      authUser?.full_name ??
      authUser?.fullName ??
      authUser?.name ??
      authUser?.username ??
      ''
  ).trim();

  const phone = String(
    body.guest_phone ??
      body.guestPhone ??
      body.phone ??
      body.contact_number ??
      body.contactNumber ??
      ''
  ).trim();

  if (!fullName && !phone) {
    return undefined;
  }

  try {
    if (phone) {
      const existingByPhone = await findGuestByPhone(phone);
      if (existingByPhone) return existingByPhone;
    }

    if (fullName) {
      const byName = await query(
        'SELECT id FROM guests WHERE LOWER(full_name) = LOWER($1) LIMIT 1',
        [fullName]
      );
      if (byName.rows[0]) return byName.rows[0].id;
    }

    const label = fullName || phone;
    return await insertGuest(label, phone);
  } catch (err) {
    throw badRequest(err?.message || 'Unable to resolve guest record');
  }
}

function normalizeReservationQuery(req, res, next) {
  const q = { ...req.query };

  if (typeof q.type === 'string') {
    const t = q.type.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (t === 'overnight') q.type = 'overnight_cottage';
    else if (t === 'day' || t === 'day_use' || t === 'daytour' || t === 'day_tour') {
      q.type = 'day_cottage';
    } else if (t === '') delete q.type;
    else q.type = t;
  }

  if (typeof q.status === 'string') {
    const s = q.status.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (s === '' || s === 'all') delete q.status;
    else q.status = s;
  }

  if (q.date === '') delete q.date;
  if (q.guest_id === '') delete q.guest_id;

  req.query = q;
  next();
}

function normalizeReservationBody(req, res, next) {
  const body = { ...req.body };

  if (body.guest_id === undefined && body.guestId !== undefined) body.guest_id = body.guestId;
  if (body.cottage_id === undefined && body.cottageId !== undefined) body.cottage_id = body.cottageId;
  if (body.room_id === undefined && body.roomId !== undefined) body.room_id = body.roomId;
  if (body.check_in === undefined && body.checkIn !== undefined) body.check_in = body.checkIn;
  if (body.check_out === undefined && body.checkOut !== undefined) body.check_out = body.checkOut;

  const rawType =
    body.type ??
    body.stayType ??
    body.stay_type ??
    body.reservationType ??
    body.reservation_type;

  if (typeof rawType === 'string') {
    const normalized = rawType.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (normalized === 'overnight') {
      body.type = body.cottage_id ? 'overnight_cottage' : 'room';
    } else if (
      normalized === 'day' ||
      normalized === 'day_use' ||
      normalized === 'daytour' ||
      normalized === 'day_tour'
    ) {
      body.type = 'day_cottage';
    } else {
      body.type = normalized;
    }
  }

  const accValue = body.accommodation_id ?? body.accommodationId ?? body.accommodation;
  if (accValue !== undefined) {
    if (typeof accValue === 'string' && /cottage/i.test(accValue) && !body.type) {
      body.type = body.check_out ? 'overnight_cottage' : 'day_cottage';
    }
    if (
      (body.type === 'day_cottage' || body.type === 'overnight_cottage') &&
      body.cottage_id === undefined
    ) {
      body.cottage_id = accValue;
    } else if (body.room_id === undefined) {
      body.room_id = accValue;
    }
  }

  if (body.type === 'day_cottage' && !body.date && body.check_in) {
    body.date = body.check_in;
  }

  if (typeof body.session === 'string') {
    body.session = body.session.trim().toLowerCase();
  }

  for (const key of ['guest_id', 'cottage_id', 'room_id']) {
    if (body[key] !== undefined) {
      body[key] = toPositiveInt(body[key]);
    }
  }

  req.body = body;
  next();
}

async function handleStatusTransition(req, res, explicitAction) {
  const existing = await service.getReservation(req.params.id);
  if (!existing) throw notFound('Reservation not found');

  const authUser = getEffectiveUser(req);

  const rawTarget = String(
    explicitAction ?? req.body?.action ?? req.body?.status ?? ''
  )
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  if (!rawTarget) {
    throw badRequest('Action or status is required');
  }

  const isCancel =
    rawTarget === 'cancel' || rawTarget === 'cancelled' || rawTarget === 'canceled';

  if (isCancel) {
    if (authUser && !(await canAccessReservation(existing, authUser))) {
      throw forbidden('You do not have access to cancel this reservation');
    }

    const currentStatus = String(existing.status || '').toLowerCase();
    if (currentStatus === 'cancelled' || currentStatus === 'canceled') {
      return res.json(existing);
    }
    if (
      authUser &&
      !isStaffOrAdmin(authUser) &&
      (currentStatus === 'checked_in' || currentStatus === 'checked_out')
    ) {
      throw badRequest('Cannot cancel a reservation that has already checked in or checked out.');
    }

    return res.json(await service.changeStatus(req.params.id, 'cancel'));
  }

  if (authUser && !isStaffOrAdmin(authUser)) {
    throw forbidden('Only staff or admin can perform this action');
  }

  const actionMap = {
    checkin: 'checkin',
    checked_in: 'checkin',
    checkout: 'checkout',
    checked_out: 'checkout',
    completed: 'checkout',
    confirm: 'confirm',
    confirmed: 'confirm',
    pending: 'pending',
    reserved: 'reserved',
    reject: 'reject',
    rejected: 'reject',
  };

  return res.json(await service.changeStatus(req.params.id, actionMap[rawTarget] || rawTarget));
}

router.use(optionalAuth);

router.get(
  '/',
  normalizeReservationQuery,
  validate(listSchema, 'query'),
  asyncHandler(async (req, res) => {
    const authUser = getEffectiveUser(req);
    const rows = await service.listReservations(req.query);

    if (!authUser || isStaffOrAdmin(authUser)) {
      return res.json(rows);
    }

    const userId = getAuthUserId(authUser);
    const allowedGuestIds = await resolveGuestIdsForUser(authUser);

    const filtered = (rows || []).filter((r) => {
      const creatorId = r.created_by ?? r.createdBy ?? r.user_id ?? null;
      const matchesUser = userId && creatorId && String(creatorId) === String(userId);
      const matchesGuest =
        r.guest_id && allowedGuestIds.includes(Number(r.guest_id));
      return Boolean(matchesUser || matchesGuest);
    });

    return res.json(filtered);
  })
);

router.post(
  '/',
  normalizeReservationBody,
  asyncHandler(async (req, res, next) => {
    const authUser = getEffectiveUser(req);
    req.body.guest_id = await resolveGuestId(req.body, authUser);
    next();
  }),
  validate(createSchema),
  asyncHandler(async (req, res) => {
    const authUser = getEffectiveUser(req);
    const userId = getAuthUserId(authUser);
    const created = await service.createReservation(req.body, userId);
    return res.status(201).json(created);
  })
);

router.get(
  '/:id',
  validate(idParam, 'params'),
  asyncHandler(async (req, res) => {
    const authUser = getEffectiveUser(req);
    const reservation = await service.getReservation(req.params.id);
    if (!reservation) throw notFound('Reservation not found');
    if (authUser && !(await canAccessReservation(reservation, authUser))) {
      throw forbidden('You do not have access to this reservation');
    }

    let rentals = [];
    try {
      rentals = (
        await query('SELECT * FROM rentals WHERE reservation_id = $1 ORDER BY id', [req.params.id])
      ).rows;
    } catch (_) {
      rentals = [];
    }
    let payments = [];
    try {
      payments = (
        await query('SELECT * FROM payments WHERE reservation_id = $1 ORDER BY id', [req.params.id])
      ).rows;
    } catch (_) {
      payments = [];
    }
    res.json({ ...reservation, rentals, payments });
  })
);

router.get(
  '/:id/balance',
  validate(idParam, 'params'),
  asyncHandler(async (req, res) => {
    const authUser = getEffectiveUser(req);
    const r = await service.getReservation(req.params.id);
    if (!r) throw notFound('Reservation not found');
    if (authUser && !(await canAccessReservation(r, authUser))) {
      throw forbidden('You do not have access to this reservation');
    }

    res.json({
      reservation_id: r.id,
      base_total: r.base_total,
      rentals_total: r.rentals_total,
      total: r.total,
      paid: r.paid_total,
      balance: r.balance,
    });
  })
);

router.patch(
  '/:id/cancel',
  validate(idParam, 'params'),
  asyncHandler(async (req, res) => handleStatusTransition(req, res, 'cancel'))
);

router.patch(
  '/:id/status',
  validate(idParam, 'params'),
  asyncHandler(async (req, res) => handleStatusTransition(req, res, null))
);

router.patch(
  '/:id',
  validate(idParam, 'params'),
  asyncHandler(async (req, res) => handleStatusTransition(req, res, null))
);

for (const action of ['checkin', 'checkout']) {
  router.patch(
    `/:id/${action}`,
    validate(idParam, 'params'),
    asyncHandler(async (req, res) => handleStatusTransition(req, res, action))
  );
}

module.exports = router;