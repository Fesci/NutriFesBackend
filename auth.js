const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

/**
 * Autenticación de usuario único (la licenciada).
 *
 * Variables de entorno requeridas:
 *   ADMIN_USERNAME       Usuario para iniciar sesión.
 *   ADMIN_PASSWORD       Contraseña (se carga en las variables de entorno de Render, nunca en el código).
 *                        Alternativa: ADMIN_PASSWORD_HASH con un hash bcrypt (`npm run hash-password`).
 *   JWT_SECRET           Cadena larga y aleatoria para firmar los tokens (en Render: botón "Generate").
 * Opcional:
 *   SESSION_DAYS         Días que dura la sesión abierta (por defecto 30).
 *   SUPERADMIN_USERNAME  Usuario de súper administrador (el desarrollador). Ve la papelera y puede restaurar.
 *   SUPERADMIN_PASSWORD  Su contraseña (o SUPERADMIN_PASSWORD_HASH con un hash bcrypt).
 *
 * Roles: "user" (la licenciada) y "superadmin".
 */

const SESSION_DAYS = parseInt(process.env.SESSION_DAYS, 10) || 30;

// Límite simple de intentos fallidos por IP, para frenar ataques de fuerza bruta.
// Bloqueo corto: alcanza contra ataques y no deja a la licenciada sin acceso en plena consulta.
const MAX_FAILED_ATTEMPTS = 10;
const LOCKOUT_MINUTES = 2;
const LOCKOUT_MS = LOCKOUT_MINUTES * 60 * 1000;
const WARN_WHEN_REMAINING = 3; // desde cuántos intentos restantes se avisa
const LOCKED_MESSAGE = `Demasiados intentos fallidos. Esperá ${LOCKOUT_MINUTES} minutos y volvé a probar.`;
const failedAttempts = new Map(); // ip -> { count, lockedUntil }

function getConfig() {
  const { ADMIN_USERNAME, ADMIN_PASSWORD, ADMIN_PASSWORD_HASH, JWT_SECRET } = process.env;
  if (!ADMIN_USERNAME || !JWT_SECRET || (!ADMIN_PASSWORD && !ADMIN_PASSWORD_HASH)) return null;
  return { ADMIN_USERNAME, ADMIN_PASSWORD, ADMIN_PASSWORD_HASH, JWT_SECRET };
}

// Cuentas habilitadas para iniciar sesión, según las variables de entorno.
function getAccounts(config) {
  const accounts = [
    { username: config.ADMIN_USERNAME, password: config.ADMIN_PASSWORD, hash: config.ADMIN_PASSWORD_HASH, role: 'user' },
  ];
  const { SUPERADMIN_USERNAME, SUPERADMIN_PASSWORD, SUPERADMIN_PASSWORD_HASH } = process.env;
  if (SUPERADMIN_USERNAME && (SUPERADMIN_PASSWORD || SUPERADMIN_PASSWORD_HASH)) {
    accounts.push({
      username: SUPERADMIN_USERNAME,
      password: SUPERADMIN_PASSWORD,
      hash: SUPERADMIN_PASSWORD_HASH,
      role: 'superadmin',
    });
  }
  return accounts;
}

// Compara la contraseña ingresada contra el hash (si existe) o contra la contraseña en texto.
async function passwordMatches(input, account) {
  if (account.hash) {
    return bcrypt.compare(input, account.hash);
  }
  // Comparación en tiempo constante, para no filtrar información por el tiempo de respuesta.
  const a = crypto.createHash('sha256').update(input).digest();
  const b = crypto.createHash('sha256').update(account.password).digest();
  return crypto.timingSafeEqual(a, b);
}

function assertConfigured() {
  const missing = ['ADMIN_USERNAME', 'JWT_SECRET'].filter((k) => !process.env[k]);
  if (!process.env.ADMIN_PASSWORD && !process.env.ADMIN_PASSWORD_HASH) missing.push('ADMIN_PASSWORD');
  if (missing.length) {
    console.error(`[auth] Faltan variables de entorno: ${missing.join(', ')}. El login no va a funcionar.`);
  }
}

function isLocked(ip) {
  const entry = failedAttempts.get(ip);
  return entry && entry.lockedUntil && entry.lockedUntil > Date.now();
}

// Registra un intento fallido y devuelve cuántos quedan antes del bloqueo (0 = quedó bloqueado).
function registerFailure(ip) {
  const entry = failedAttempts.get(ip) || { count: 0, lockedUntil: 0 };
  entry.count += 1;
  const remaining = MAX_FAILED_ATTEMPTS - entry.count;
  if (entry.count >= MAX_FAILED_ATTEMPTS) {
    entry.lockedUntil = Date.now() + LOCKOUT_MS;
    entry.count = 0;
  }
  failedAttempts.set(ip, entry);
  return Math.max(remaining, 0);
}

const router = express.Router();

router.post('/login', async (req, res) => {
  const config = getConfig();
  if (!config) {
    return res.status(500).json({ error: 'El servidor no tiene configurado el usuario de acceso.' });
  }

  const ip = req.ip;
  if (isLocked(ip)) {
    return res.status(429).json({ error: LOCKED_MESSAGE });
  }

  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: 'Ingresá usuario y contraseña.' });
  }

  const wanted = String(username).trim().toLowerCase();
  const accounts = getAccounts(config);
  // Si el usuario no existe se compara igual contra la primera cuenta, para no revelar cuál de los dos falló.
  const account = accounts.find((a) => a.username.trim().toLowerCase() === wanted);
  const passOk = await passwordMatches(String(password), account || accounts[0]);

  if (!account || !passOk) {
    const remaining = registerFailure(ip);
    if (remaining === 0) {
      return res.status(429).json({ error: LOCKED_MESSAGE });
    }
    let error = 'Usuario o contraseña incorrectos.';
    if (remaining <= WARN_WHEN_REMAINING) {
      error += remaining === 1 ? ' Te queda 1 intento.' : ` Te quedan ${remaining} intentos.`;
    }
    return res.status(401).json({ error });
  }

  failedAttempts.delete(ip);
  const token = jwt.sign({ sub: account.username, role: account.role }, config.JWT_SECRET, {
    expiresIn: `${SESSION_DAYS}d`,
  });
  res.json({ token, username: account.username, role: account.role, expiresInDays: SESSION_DAYS });
});

// Middleware: exige un token válido en el header Authorization: Bearer <token>
function requireAuth(req, res, next) {
  const config = getConfig();
  if (!config) {
    return res.status(500).json({ error: 'El servidor no tiene configurado el usuario de acceso.' });
  }

  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ error: 'Necesitás iniciar sesión.' });
  }

  try {
    req.user = jwt.verify(token, config.JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'La sesión venció. Volvé a iniciar sesión.' });
  }
}

// Middleware: solo el súper administrador. Usar después de requireAuth.
function requireSuperAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'superadmin') {
    return res.status(403).json({ error: 'Solo el administrador del sistema puede hacer esto.' });
  }
  next();
}

router.get('/me', requireAuth, (req, res) => {
  res.json({ username: req.user.sub, role: req.user.role || 'user' });
});

module.exports = { authRouter: router, requireAuth, requireSuperAdmin, assertConfigured };
