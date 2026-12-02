const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { query } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const validate = require('../middleware/validate');
const asyncHandler = require('../utils/asyncHandler');
const { notFound, badRequest } = require('../utils/errors');
const { buildUpdate } = require('../utils/sql');
const { text, idParam } = require('../schemas');

const COLUMNS = 'id, username, full_name, role, active, created_at';
const password = z
  .string({ required_error: 'required' })
  .min(8, 'must be at least 8 characters')
  .max(72);
const role = z.enum(['admin', 'cashier', 'guest'], {
  errorMap: () => ({ message: 'must be admin, cashier, or guest' }),
});

const createSchema = z.object({
  username: text(50).regex(
    /^[a-z0-9._-]{3,50}$/,
    'use 3 to 50 lowercase letters, numbers, dot, dash or underscore'
  ),
  password,
  full_name: text(100),
  role,
});

const updateSchema = z
  .object({
    full_name: text(100).optional(),
    role: role.optional(),
    active: z.boolean().optional(),
    password: password.optional(),
  })
  .refine((d) => Object.keys(d).length > 0, 'nothing to update');

const updateUserHandler = asyncHandler(async (req, res) => {
  const data = { ...req.body };
  if (
    String(req.params.id) === String(req.user?.id) &&
    (data.active === false || (data.role && data.role !== 'admin'))
  ) {
    throw badRequest('You cannot deactivate or demote your own account');
  }
  if (data.password) {
    data.password_hash = await bcrypt.hash(data.password, 10);
    delete data.password;
  }
  const { text: sql, values } = buildUpdate('users', req.params.id, data);
  const { rows } = await query(sql.replace('RETURNING *', `RETURNING ${COLUMNS}`), values);
  if (!rows[0]) throw notFound('User not found');
  res.json(rows[0]);
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { rows } = await query(`SELECT ${COLUMNS} FROM users ORDER BY username`);
    res.json(rows);
  })
);

router.post(
  '/',
  validate(createSchema),
  asyncHandler(async (req, res) => {
    const { username, password: plain, full_name, role: userRole } = req.body;
    const hash = await bcrypt.hash(plain, 10);
    const { rows } = await query(
      `INSERT INTO users (username, password_hash, full_name, role) VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
      [username, hash, full_name, userRole]
    );
    res.status(201).json(rows[0]);
  })
);

router.patch(
  '/:id',
  validate(idParam, 'params'),
  validate(updateSchema),
  updateUserHandler
);

router.put(
  '/:id',
  validate(idParam, 'params'),
  validate(updateSchema),
  updateUserHandler
);

router.delete(
  '/:id',
  authenticate,
  requireRole('admin'),
  validate(idParam, 'params'),
  asyncHandler(async (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
      throw badRequest('Invalid user id');
    }
    if (String(userId) === String(req.user?.id)) {
      throw badRequest('You cannot delete your own account');
    }

    try {
      const { rows } = await query(
        'DELETE FROM users WHERE id = $1 RETURNING id, username, full_name, role',
        [userId]
      );
      if (!rows[0]) throw notFound('User not found');
      return res.json({ message: 'User deleted.', user: rows[0] });
    } catch (err) {
      if (err?.code === '23503') {
        throw badRequest('Cannot delete user because related records exist.');
      }
      throw err;
    }
  })
);

module.exports = router;