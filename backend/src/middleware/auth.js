const jwt = require('jsonwebtoken');
const config = require('../config');
const { query } = require('../db');
const { unauthorized, forbidden } = require('../utils/errors');

const signToken = (user) =>
  jwt.sign({ id: user.id, role: user.role }, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn,
  });

async function authenticate(req, res, next) {
  try {
    const authHeader = String(req.headers.authorization || '');
    const match = authHeader.match(/^\s*Bearer\s+(\S+)\s*$/i);
    const token = match ? match[1] : null;

    if (!token) {
      throw unauthorized('Authentication token is required.');
    }

    let payload;
    try {
      payload = jwt.verify(token, config.jwtSecret);
    } catch {
      throw unauthorized('Session expired. Please log in again.');
    }

    const { rows } = await query(
      'SELECT id, username, full_name, role, active FROM users WHERE id = $1',
      [payload.id]
    );
    const user = rows[0];
    if (!user || !user.active) {
      throw unauthorized('Account is not active.');
    }

    req.user = user;
    res.set('X-Refresh-Token', signToken(user));
    return next();
  } catch (err) {
    return next(err);
  }
}

const requireRole =
  (...roles) =>
  (req, res, next) => {
    if (!req.user) {
      return next(unauthorized('Authentication required.'));
    }

    const allowedRoles = roles.map((r) => String(r).trim().toLowerCase());
    const currentRole = String(req.user.role || '').trim().toLowerCase();

    return allowedRoles.includes(currentRole)
      ? next()
      : next(forbidden('You do not have permission to perform this action.'));
  };

module.exports = { signToken, authenticate, requireRole };