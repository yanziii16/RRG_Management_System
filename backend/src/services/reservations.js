const { pool, withTransaction } = require('../db');
const { badRequest, notFound, conflict } = require('../utils/errors');
const { todayManila } = require('../utils/dates');
const { pickRate, nightsTotal, computeBalance, round2 } = require('../utils/pricing');

const CHECK_IN_TIME = '14:00';
const CHECK_OUT_TIME = '12:00';

const BASE_SELECT = `
  SELECT r.id, r.type, r.status, r.check_in, r.check_out, r.session, r.base_total, r.created_at,
         r.guest_id, g.full_name AS guest_name,
         r.cottage_id, c.name AS cottage_name, r.room_id, rm.room_number,
         0::numeric AS rentals_total,
         0::numeric AS paid_total
  FROM reservations r
  LEFT JOIN guests g ON g.id = r.guest_id
  LEFT JOIN cottages c ON c.id = r.cottage_id
  LEFT JOIN rooms rm ON rm.id = r.room_id`;

function present(row) {
  const baseTotal = Number(row.base_total || 0);
  const rentalsTotal = Number(row.rentals_total || 0);
  const paidTotal = Number(row.paid_total || 0);
  const total = round2(baseTotal + rentalsTotal);
  const overnight = row.type !== 'day_cottage';
  return {
    ...row,
    base_total: baseTotal,
    rentals_total: rentalsTotal,
    paid_total: paidTotal,
    unit_name: row.type === 'room' ? `Room ${row.room_number}` : row.cottage_name,
    total,
    balance: computeBalance(total, paidTotal),
    check_in_time: overnight ? CHECK_IN_TIME : null,
    check_out_time: overnight ? CHECK_OUT_TIME : null,
  };
}

async function attachTotals(client, row) {
  let rentalsTotal = 0;
  let paidTotal = 0;

  try {
    const rRes = await client.query(
      'SELECT COALESCE(SUM(amount), 0) AS total FROM rentals WHERE reservation_id = $1',
      [row.id]
    );
    rentalsTotal = Number(rRes.rows[0]?.total ?? 0);
  } catch (_) {
    rentalsTotal = 0;
  }

  try {
    const pRes = await client.query(
      'SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE reservation_id = $1',
      [row.id]
    );
    paidTotal = Number(pRes.rows[0]?.total ?? 0);
  } catch (_) {
    paidTotal = 0;
  }

  return present({
    ...row,
    rentals_total: rentalsTotal,
    paid_total: paidTotal,
  });
}

async function getReservation(id, db = pool) {
  const { rows } = await db.query(`${BASE_SELECT} WHERE r.id = $1`, [id]);
  if (!rows[0]) return null;
  return attachTotals(db, rows[0]);
}

async function listReservations({ date, status, type, guest_id }) {
  const where = [];
  const values = [];
  const add = (sql, value) => {
    values.push(value);
    where.push(sql.replaceAll('?', `$${values.length}`));
  };
  if (date) add('(r.check_in <= ?::date AND r.check_out >= ?::date)', date);
  if (status) add('LOWER(r.status) = LOWER(?)', status);
  if (type) add('r.type = ?', type);
  if (guest_id) add('r.guest_id = ?', guest_id);
  const sql = `${BASE_SELECT} ${
    where.length ? `WHERE ${where.join(' AND ')}` : ''
  } ORDER BY r.check_in DESC, r.id DESC LIMIT 500`;
  const { rows } = await pool.query(sql, values);
  const out = [];
  for (const row of rows) {
    out.push(await attachTotals(pool, row));
  }
  return out;
}

async function findConflict(client, input) {
  const active = "LOWER(status) IN ('reserved', 'confirmed', 'checked_in')";
  if (input.type === 'day_cottage') {
    const { rows } = await client.query(
      `SELECT id FROM reservations
       WHERE cottage_id = $1 AND ${active}
         AND ((type = 'day_cottage' AND check_in = $2::date AND LOWER(COALESCE(session, '')) = LOWER($3))
           OR (type = 'overnight_cottage' AND $2::date >= check_in AND $2::date < check_out))
       LIMIT 1`,
      [input.cottage_id, input.date, input.session]
    );
    return rows[0];
  }
  if (input.type === 'overnight_cottage') {
    const { rows } = await client.query(
      `SELECT id FROM reservations
       WHERE cottage_id = $1 AND ${active}
         AND ((type = 'overnight_cottage' AND check_in < $3::date AND check_out > $2::date)
           OR (type = 'day_cottage' AND check_in >= $2::date AND check_in < $3::date))
       LIMIT 1`,
      [input.cottage_id, input.check_in, input.check_out]
    );
    return rows[0];
  }
  const { rows } = await client.query(
    `SELECT id FROM reservations
     WHERE room_id = $1 AND ${active} AND check_in < $3::date AND check_out > $2::date
     LIMIT 1`,
    [input.room_id, input.check_in, input.check_out]
  );
  return rows[0];
}

const CONFLICT_MESSAGE = {
  day_cottage: 'This cottage is already booked for that date and session',
  overnight_cottage: 'This cottage is already booked for some of those dates',
  room: 'This room is already booked for some of those dates',
};

async function createReservation(input, userId) {
  const today = todayManila();
  const checkIn = input.type === 'day_cottage' ? input.date : input.check_in;
  const checkOut = input.type === 'day_cottage' ? input.date : input.check_out;
  if (checkIn < today) throw badRequest('The date cannot be in the past');

  return withTransaction(async (client) => {
    const guest = await client.query('SELECT id FROM guests WHERE id = $1', [input.guest_id]);
    if (!guest.rows[0]) throw notFound('Guest not found');

    let unit;
    if (input.type === 'room') {
      unit = (
        await client.query('SELECT * FROM rooms WHERE id = $1 FOR UPDATE', [input.room_id])
      ).rows[0];
      if (!unit) throw notFound('Room not found');
    } else {
      unit = (
        await client.query('SELECT * FROM cottages WHERE id = $1 FOR UPDATE', [input.cottage_id])
      ).rows[0];
      if (!unit) throw notFound('Cottage not found');
    }

    if (unit.active === false) {
      throw conflict('This cottage or room is not in service');
    }

    if (await findConflict(client, input)) {
      throw conflict(CONFLICT_MESSAGE[input.type]);
    }

    let baseTotal;
    if (input.type === 'day_cottage') {
      baseTotal = pickRate(unit.rate, unit.weekend_rate, checkIn);
    } else if (input.type === 'overnight_cottage') {
      baseTotal = nightsTotal(unit.rate, unit.weekend_rate, checkIn, checkOut);
    } else {
      baseTotal = nightsTotal(unit.rate_per_night, unit.weekend_rate, checkIn, checkOut);
    }

    const safeUserId = userId ?? null;

    let insertedRow;
    try {
      const { rows } = await client.query(
        `INSERT INTO reservations (guest_id, type, cottage_id, room_id, check_in, check_out, session, base_total, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'reserved', $9) RETURNING id`,
        [
          input.guest_id,
          input.type,
          input.type === 'room' ? null : input.cottage_id,
          input.type === 'room' ? input.room_id : null,
          checkIn,
          checkOut,
          input.type === 'day_cottage' ? input.session : null,
          baseTotal,
          safeUserId,
        ]
      );
      insertedRow = rows[0];
    } catch (err) {
      if (err.code === '42703') {
        const { rows } = await client.query(
          `INSERT INTO reservations (guest_id, type, cottage_id, room_id, check_in, check_out, session, base_total, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [
            input.guest_id,
            input.type,
            input.type === 'room' ? null : input.cottage_id,
            input.type === 'room' ? input.room_id : null,
            checkIn,
            checkOut,
            input.type === 'day_cottage' ? input.session : null,
            baseTotal,
            safeUserId,
          ]
        );
        insertedRow = rows[0];
      } else {
        throw err;
      }
    }

    return getReservation(insertedRow.id, client);
  });
}

function normalizeAction(raw) {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  const map = {
    pending: 'pending',
    reserved: 'reserved',
    confirm: 'confirmed',
    confirmed: 'confirmed',
    checkin: 'checked_in',
    checked_in: 'checked_in',
    checkout: 'checked_out',
    checked_out: 'checked_out',
    complete: 'completed',
    completed: 'completed',
    cancel: 'cancelled',
    cancelled: 'cancelled',
    canceled: 'cancelled',
    reject: 'rejected',
    rejected: 'rejected',
  };

  return map[s] || s;
}

const RULES = {
  pending() {
    return 'pending';
  },
  reserved() {
    return 'reserved';
  },
  confirmed() {
    return 'confirmed';
  },
  checked_in() {
    return 'checked_in';
  },
  checked_out() {
    return 'checked_out';
  },
  completed() {
    return 'completed';
  },
  cancelled(r) {
    if (r.status === 'cancelled') return 'cancelled';
    return 'cancelled';
  },
  rejected() {
    return 'rejected';
  },
};

async function changeStatus(id, action) {
  const normalized = normalizeAction(action);
  const handler = RULES[normalized];
  if (!handler) {
    throw badRequest(`Unsupported reservation status transition: ${action}`);
  }

  return withTransaction(async (client) => {
    const { rows } = await client.query('SELECT * FROM reservations WHERE id = $1 FOR UPDATE', [id]);
    if (!rows[0]) throw notFound('Reservation not found');
    const next = handler(rows[0]);
    try {
      await client.query('UPDATE reservations SET status = $1 WHERE id = $2', [next, id]);
    } catch (err) {
      if (err.code === '23514') {
        throw badRequest(`Database rejected status "${next}". Update reservations_status_check if needed.`);
      }
      throw err;
    }
    return getReservation(id, client);
  });
}

module.exports = { getReservation, listReservations, createReservation, changeStatus };