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
 */

const SESSION_DAYS = parseInt(process.env.SESSION_DAYS, 10) || 30;

// Límite simple de intentos fallidos por IP, para frenar ataques de fuerza bruta.
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const failedAttempts = new Map(); // ip -> { count, lockedUntil }

function getConfig() {
  const { ADMIN_USERNAME, ADMIN_PASSWORD, ADMIN_PASSWORD_HASH, JWT_SECRET } = process.env;
  if (!ADMIN_USERNAME || !JWT_SECRET || (!ADMIN_PASSWORD && !ADMIN_PASSWORD_HASH)) return null;
  return { ADMIN_USERNAME, ADMIN_PASSWORD, ADMIN_PASSWORD_HASH, JWT_SECRET };
}

// Compara la contraseña ingresada contra el hash (si existe) o contra la contraseña en texto.
async function passwordMatches(input, config) {
  if (config.ADMIN_PASSWORD_HASH) {
    return bcrypt.compare(input, config.ADMIN_PASSWORD_HASH);
  }
  // Comparación en tiempo constante, para no filtrar información por el tiempo de respuesta.
  const a = crypto.createHash('sha256').update(input).digest();
  const b = crypto.createHash('sha256').update(config.ADMIN_PASSWORD).digest();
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

function registerFailure(ip) {
  const entry = failedAttempts.get(ip) || { count: 0, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= MAX_FAILED_ATTEMPTS) {
    entry.lockedUntil = Date.now() + LOCKOUT_MS;
    entry.count = 0;
  }
  failedAttempts.set(ip, entry);
}

const router = express.Router();

router.post('/login', async (req, res) => {
  const config = getConfig();
  if (!config) {
    return res.status(500).json({ error: 'El servidor no tiene configurado el usuario de acceso.' });
  }

  const ip = req.ip;
  if (isLocked(ip)) {
    return res.status(429).json({ error: 'Demasiados intentos fallidos. Esperá 15 minutos y volvé a probar.' });
  }

  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: 'Ingresá usuario y contraseña.' });
  }

  const userOk = String(username).trim().toLowerCase() === config.ADMIN_USERNAME.trim().toLowerCase();
  // Se compara siempre el hash, aunque el usuario no coincida, para no revelar cuál de los dos falló.
  const passOk = await passwordMatches(String(password), config);

  if (!userOk || !passOk) {
    registerFailure(ip);
    return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
  }

  failedAttempts.delete(ip);
  const token = jwt.sign({ sub: config.ADMIN_USERNAME }, config.JWT_SECRET, {
    expiresIn: `${SESSION_DAYS}d`,
  });
  res.json({ token, username: config.ADMIN_USERNAME, expiresInDays: SESSION_DAYS });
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

router.get('/me', requireAuth, (req, res) => {
  res.json({ username: req.user.sub });
});

module.exports = { authRouter: router, requireAuth, assertConfigured };
