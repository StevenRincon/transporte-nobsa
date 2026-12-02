import express, { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import { MongoClient, type Collection } from 'mongodb';
import nodemailer from 'nodemailer';
import {
  getTransportDestinations,
  getTransportStopNames,
  gradeCodeFromLabel,
  normalizeTransportName,
} from './src/data/transportRoutes.js';
import { generateInscriptionPDF } from './src/utils/pdfGenerator.js';
import type { Inscription } from './src/types/index.js';

import 'dotenv/config';

const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
const JWT_SECRET = process.env.AUTH_SECRET || process.env.JWT_SECRET;
const MONGODB_URI = process.env.MONGODB_URI;
const MONGODB_DB = process.env.MONGODB_DB || 'feria_robotica_nobsa';
const EDIT_CODE_LIFETIME_MS = 10 * 60 * 1000;
const EDIT_CODE_RESEND_DELAY_MS = 10 * 60 * 1000;
const EDIT_TOKEN_LIFETIME_MS = 15 * 60 * 1000;
const MAX_EDIT_CODE_ATTEMPTS = 5;

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

const PROJECT_ROOT = process.cwd();
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'database.json');
const MONGO_STATE_ID = 'application-state';
let mongoClientPromise: Promise<MongoClient> | undefined;

// Initial 44 Bus Stops strictly from Excel
const INITIAL_BUS_STOPS = [
  "3 Esquinas",
  "La Chata",
  "Esc. Dicho",
  "Salitre",
  "Campanario",
  "Capilla Puntalarga",
  "Tienda La Oficina",
  "Acapulco",
  "Suazapawa",
  "Capilla de Ucuenga",
  "Las Minas",
  "Hornos de Cal",
  "Capilla Caleras",
  "Las Minas",
  "Hornos de Cal",
  "Capilla Caleras",
  "La Playita",
  "Transformador",
  "Bomba Texaco",
  "Areneras",
  "Romboy",
  "Asaderos",
  "Flia Cely",
  "Flia Martínez",
  "La Torre",
  "Canchas Cruz",
  "El Bosque",
  "Inspección de Policía",
  "Sector Triángulo",
  "Martha Mora",
  "Sector Alto",
  "JAC Chámeza Menor",
  "Biosaludable",
  "JAC Bonza",
  "Holcim",
  "Parque Central – Nobsa",
  "Asonobsa",
  "Holcim",
  "Bonza",
  "Parque Biosaludable",
  "Martha Mora",
  "Glorieta Gustavo Jiménez",
  "Límite Argos-Nazareth",
  "El Triángulo"
].map((name, index) => {
  // Check duplicates and add operational distinction note
  const countSoFar = [
    "3 Esquinas", "La Chata", "Esc. Dicho", "Salitre", "Campanario", "Capilla Puntalarga",
    "Tienda La Oficina", "Acapulco", "Suazapawa", "Capilla de Ucuenga", "Las Minas",
    "Hornos de Cal", "Capilla Caleras", "Las Minas", "Hornos de Cal", "Capilla Caleras",
    "La Playita", "Transformador", "Bomba Texaco", "Areneras", "Romboy", "Asaderos",
    "Flia Cely", "Flia Martínez", "La Torre", "Canchas Cruz", "El Bosque",
    "Inspección de Policía", "Sector Triángulo", "Martha Mora", "Sector Alto",
    "JAC Chámeza Menor", "Biosaludable", "JAC Bonza", "Holcim", "Parque Central – Nobsa",
    "Asonobsa", "Holcim", "Bonza", "Parque Biosaludable", "Martha Mora",
    "Glorieta Gustavo Jiménez", "Límite Argos-Nazareth", "El Triángulo"
  ].slice(0, index).filter(n => n === name).length;

  let note = '';
  if (countSoFar > 0) {
    note = `Paradero ${index + 1} (Ruta/Sector ${countSoFar + 1})`;
  }

  return {
    id: `stop-${index + 1}`,
    orderNumber: index + 1,
    name: name,
    operationalNote: note,
    active: true
  };
});

const INITIAL_INSTITUTIONS = [
  { id: 'inst-1', name: 'Técnico de Nazareth', sede: 'Sede Central', fullName: 'Técnico de Nazareth – Sede Central', active: true },
  { id: 'inst-2', name: 'Institución Educativa Técnica de Nobsa', sede: 'Sede Central', fullName: 'Institución Educativa Técnica de Nobsa – Sede Central', active: true },
  { id: 'inst-3', name: 'Institución Educativa Técnica de Nobsa', sede: 'Sede Kennedy', fullName: 'Institución Educativa Técnica de Nobsa – Sede Kennedy', active: true },
  { id: 'inst-4', name: 'Institución Educativa Técnica de Nobsa', sede: 'Sede El Puente', fullName: 'Institución Educativa Técnica de Nobsa – Sede El Puente', active: true },
  { id: 'inst-5', name: 'Institución Educativa Técnica de Nobsa', sede: 'Sede San Martín', fullName: 'Institución Educativa Técnica de Nobsa – Sede San Martín', active: true },
  { id: 'inst-6', name: 'Institución Educativa Técnica de Nobsa', sede: 'Sede Dicho', fullName: 'Institución Educativa Técnica de Nobsa – Sede Dicho', active: true },
];

const INITIAL_GRADES = [
  'Transición (Preescolar)',
  'Jardín (Preescolar)',
  'Prejardín (Preescolar)',
  'Primero (1° Primaria)',
  'Segundo (2° Primaria)',
  'Tercero (3° Primaria)',
  'Cuarto (4° Primaria)',
  'Quinto (5° Primaria)',
  'Sexto (6° Secundaria)',
  'Séptimo (7° Secundaria)',
  'Octavo (8° Secundaria)',
  'Noveno (9° Secundaria)',
  'Décimo (10° Media)',
  'Once (11° Media)'
];

// Seed initial demo data
function getInitialData() {
  const adminPasswordHash = bcrypt.hashSync('Nobsa2027*', 10);
  const funcionarioPasswordHash = bcrypt.hashSync('Funcionario2027*', 10);

  const initialUsers = [
    {
      id: 'usr-1',
      name: 'Ing. Hans Sebastian Barragan (Jefe Oficina de las TIC)',
      username: 'admin_nobsa',
      passwordHash: adminPasswordHash,
      role: 'ADMIN',
      active: true,
      createdAt: '2026-11-01T08:00:00.000Z'
    },
    {
      id: 'usr-2',
      name: 'Doc. Nubia Yolima Mesa (Sec. de la Mujer y Programas sociales)',
      username: 'funcionario_nobsa',
      passwordHash: funcionarioPasswordHash,
      role: 'FUNCIONARIO',
      active: true,
      createdAt: '2026-11-01T08:30:00.000Z'
    }
  ];

  // Seed sample realistic inscriptions from Nobsa
  const sampleInscriptions = [
    {
      id: 'NOBSA-2027-TRP-00101',
      status: 'CONTINUA',
      student: {
        id: 'std-101',
        fullName: 'Mateo Alejandro Cely Vargas',
        documentType: 'Tarjeta de identidad',
        documentNumber: '1057482910',
        institution: 'Institución Educativa Técnica de Nobsa – Sede Central',
        grade: 'Octavo (8° Secundaria)',
        hasSisben: true,
        sisbenLevel: 'A1',
        sisbenMunicipality: 'Nobsa',
        busStopId: 'stop-36',
        busStopName: 'Parque Central – Nobsa',
        vigencia: 2027,
        createdAt: '2026-11-05T09:15:00.000Z'
      },
      guardian: {
        id: 'grd-101',
        fullName: 'Diana Marcela Vargas Rodríguez',
        documentType: 'Cédula de ciudadanía',
        documentNumber: '46382910',
        hasSisben: true,
        sisbenLevel: 'A1',
        sisbenMunicipality: 'Nobsa',
        email: 'diana.vargas.cely@gmail.com',
        phone: '3124567890'
      },
      authorization: {
        accepted: true,
        acceptedAt: '2026-11-05T09:14:45.000Z',
        policyVersion: '1.0-Ley1581'
      },
      createdAt: '2026-11-05T09:15:00.000Z',
      notes: 'Estudiante con excelente rendimiento académico.'
    },
    {
      id: 'NOBSA-2027-TRP-00102',
      status: 'CONTINUA',
      student: {
        id: 'std-102',
        fullName: 'Sofía Valentina Salamanca Pérez',
        documentType: 'Tarjeta de identidad',
        documentNumber: '1058293011',
        institution: 'Técnico de Nazareth – Sede Central',
        grade: 'Décimo (10° Media)',
        hasSisben: true,
        sisbenLevel: 'B2',
        sisbenMunicipality: 'Nobsa',
        busStopId: 'stop-6',
        busStopName: 'Capilla Puntalarga',
        vigencia: 2027,
        createdAt: '2026-11-06T10:30:00.000Z'
      },
      guardian: {
        id: 'grd-102',
        fullName: 'Héctor Fernando Salamanca Rincón',
        documentType: 'Cédula de ciudadanía',
        documentNumber: '9582710',
        hasSisben: true,
        sisbenLevel: 'B2',
        sisbenMunicipality: 'Nobsa',
        email: 'hector.salamanca@hotmail.com',
        phone: '3109876543'
      },
      authorization: {
        accepted: true,
        acceptedAt: '2026-11-06T10:29:10.000Z',
        policyVersion: '1.0-Ley1581'
      },
      createdAt: '2026-11-06T10:30:00.000Z'
    },
    {
      id: 'NOBSA-2027-TRP-00103',
      status: 'CONTINUA',
      student: {
        id: 'std-103',
        fullName: 'Santiago David Barrera Guío',
        documentType: 'Registro Civil',
        documentNumber: '1102938475',
        institution: 'Institución Educativa Técnica de Nobsa – Sede Kennedy',
        grade: 'Tercero (3° Primaria)',
        hasSisben: false,
        busStopId: 'stop-1',
        busStopName: '3 Esquinas',
        vigencia: 2027,
        createdAt: '2026-11-07T14:20:00.000Z'
      },
      guardian: {
        id: 'grd-103',
        fullName: 'Luz Marina Guío Chaparro',
        documentType: 'Cédula de ciudadanía',
        documentNumber: '40382911',
        hasSisben: false,
        email: 'luz.barrera.guio@gmail.com',
        phone: '3157891234'
      },
      authorization: {
        accepted: true,
        acceptedAt: '2026-11-07T14:19:00.000Z',
        policyVersion: '1.0-Ley1581'
      },
      createdAt: '2026-11-07T14:20:00.000Z'
    },
    {
      id: 'NOBSA-2027-TRP-00104',
      status: 'CONTINUA',
      student: {
        id: 'std-104',
        fullName: 'María Camila Flórez Niño',
        documentType: 'Tarjeta de identidad',
        documentNumber: '1056382914',
        institution: 'Institución Educativa Técnica de Nobsa – Sede San Martín',
        grade: 'Quinto (5° Primaria)',
        hasSisben: true,
        sisbenLevel: 'A3',
        sisbenMunicipality: 'Nobsa',
        busStopId: 'stop-3',
        busStopName: 'Esc. Dicho',
        vigencia: 2027,
        createdAt: '2026-11-08T11:45:00.000Z'
      },
      guardian: {
        id: 'grd-104',
        fullName: 'Jorge Eduardo Flórez Castro',
        documentType: 'Cédula de ciudadanía',
        documentNumber: '74182930',
        hasSisben: true,
        sisbenLevel: 'A3',
        sisbenMunicipality: 'Nobsa',
        email: 'jorge.florez@colombia.com',
        phone: '3203456781'
      },
      authorization: {
        accepted: true,
        acceptedAt: '2026-11-08T11:44:20.000Z',
        policyVersion: '1.0-Ley1581'
      },
      createdAt: '2026-11-08T11:45:00.000Z'
    },
    {
      id: 'NOBSA-2027-TRP-00105',
      status: 'NO_CONTINUA',
      declinationDetails: {
        studentFullName: 'Juan Camilo Becerra Pinto',
        documentNumber: '1057893201',
        school: 'Técnico de Nazareth – Sede Central',
        reason: 'Cambio de residencia familiar a Duitama'
      },
      createdAt: '2026-11-09T16:10:00.000Z'
    }
  ];

  const initialAuditLogs = [
    {
      id: 'log-1',
      userName: 'Sistema Automático',
      userId: 'system',
      action: 'INICIALIZACION_SISTEMA',
      recordType: 'SISTEMA',
      recordId: 'init',
      details: 'Inicialización de la plataforma de transporte escolar Nobsa 2027 con 44 paraderos y 6 sedes institucionales.',
      timestamp: '2026-11-01T08:00:00.000Z'
    }
  ];

  return {
    nextSequentialId: 106,
    busStops: INITIAL_BUS_STOPS,
    institutions: INITIAL_INSTITUTIONS,
    grades: INITIAL_GRADES,
    users: initialUsers,
    inscriptions: [],
    auditLogs: initialAuditLogs,
    emailCampaigns: [],
    emailCampaignDeliveries: [],
    emailSuppressions: [],
  };
}

let defaultDatabase: DbSchema | undefined;

function getDefaultDatabase(): DbSchema {
  defaultDatabase ??= getInitialData();
  return defaultDatabase;
}

// Database helper functions
interface DbSchema {
  nextSequentialId: number;
  busStops: any[];
  institutions: any[];
  grades: string[];
  users: any[];
  inscriptions: any[];
  auditLogs: any[];
  emailCampaigns: EmailCampaign[];
  emailCampaignDeliveries: EmailCampaignDelivery[];
  emailSuppressions: EmailSuppression[];
}

interface EmailSuppression {
  email: string;
  reason: string;
  addedAt: string;
  source: 'manual' | 'automatic';
}

interface EmailCampaignDelivery {
  campaignId: string;
  type: 'notice' | 'receipt';
  inscriptionId: string;
  email: string;
  status: 'sent' | 'uncertain';
  sentAt: string;
}

interface EmailCampaignFailure {
  email: string;
  reason: string;
  failedAt: string;
}

interface EmailCampaign {
  id: string;
  type: 'notice' | 'receipt';
  createdAt: string;
  createdBy: string;
  recipientIds: string[];
  nextIndex: number;
  sentCount: number;
  failedCount: number;
  failedInscriptionIds: string[];
  skippedCount?: number;
  suppressedCount?: number;
  failures?: EmailCampaignFailure[];
  status: 'RUNNING' | 'COMPLETED';
  lockUntil?: number;
  processing?: { index: number; inscriptionId: string; email?: string };
  retryAfter?: number;
  completedAt?: string;
}

function getEmailDeliveryKey(type: EmailCampaign['type'], inscriptionId: string, email: string) {
  return JSON.stringify([type, inscriptionId, email.trim().toLowerCase()]);
}

function findEmailSuppression(db: DbSchema, email: string) {
  const normalizedEmail = email.trim().toLowerCase();
  return db.emailSuppressions.find((entry) => entry.email.trim().toLowerCase() === normalizedEmail);
}

function suppressEmail(db: DbSchema, email: string, reason: string, source: EmailSuppression['source']) {
  const normalizedEmail = email.trim().toLowerCase();
  const existing = findEmailSuppression(db, normalizedEmail);
  if (existing) return existing;

  const suppression: EmailSuppression = {
    email: normalizedEmail,
    reason: reason.replace(/\s+/g, ' ').trim().slice(0, 300),
    addedAt: new Date().toISOString(),
    source,
  };
  db.emailSuppressions.push(suppression);
  return suppression;
}

type StoredDbSchema = DbSchema & { _id: string };

function getMongoCollection(): Promise<Collection<StoredDbSchema>> {
  if (!MONGODB_URI) {
    throw new Error('Falta configurar MONGODB_URI para conectar la base de datos.');
  }

  mongoClientPromise ??= new MongoClient(MONGODB_URI).connect();
  return mongoClientPromise.then((client) =>
    client.db(MONGODB_DB).collection<StoredDbSchema>('applicationState')
  );
}

function normalizeDatabase(parsed: unknown): DbSchema {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('La base de datos no contiene un objeto JSON válido.');
  }

  const data = parsed as Partial<DbSchema>;
  const defaults = getDefaultDatabase();
  const normalized: DbSchema = {
    nextSequentialId: Number.isInteger(data.nextSequentialId) ? data.nextSequentialId! : defaults.nextSequentialId,
    busStops: Array.isArray(data.busStops) ? data.busStops : structuredClone(defaults.busStops),
    institutions: Array.isArray(data.institutions) ? data.institutions : structuredClone(defaults.institutions),
    grades: [...new Set([...defaults.grades, ...(Array.isArray(data.grades) ? data.grades : [])])],
    users: Array.isArray(data.users) ? data.users : structuredClone(defaults.users),
    inscriptions: Array.isArray(data.inscriptions)
      ? data.inscriptions.map((inscription: any) => {
          if (inscription?.student) {
            delete inscription.student.destination;
          }
          return inscription;
        })
      : [],
    auditLogs: Array.isArray(data.auditLogs) ? data.auditLogs : structuredClone(defaults.auditLogs),
    emailCampaigns: Array.isArray(data.emailCampaigns) ? data.emailCampaigns : [],
    emailCampaignDeliveries: Array.isArray(data.emailCampaignDeliveries) ? data.emailCampaignDeliveries : [],
    emailSuppressions: Array.isArray(data.emailSuppressions) ? data.emailSuppressions : [],
  };

  const deliveryKeys = new Set(normalized.emailCampaignDeliveries.map((delivery) =>
    getEmailDeliveryKey(delivery.type, delivery.inscriptionId, delivery.email)
  ));
  for (const campaign of normalized.emailCampaigns) {
    const recipientIds = Array.isArray(campaign.recipientIds) ? campaign.recipientIds : [];
    const processedCount = Number.isInteger(campaign.nextIndex)
      ? Math.min(Math.max(campaign.nextIndex, 0), recipientIds.length)
      : 0;
    const failedIds = new Set(campaign.failedInscriptionIds || []);
    for (let index = 0; index < processedCount; index += 1) {
      const inscriptionId = recipientIds[index];
      if (failedIds.has(inscriptionId)) continue;
      const inscription = normalized.inscriptions.find((item: any) => item.id === inscriptionId);
      const email = inscription?.guardian?.email;
      if (typeof email !== 'string' || !email.trim()) continue;

      const key = getEmailDeliveryKey(campaign.type, inscriptionId, email);
      if (deliveryKeys.has(key)) continue;
      normalized.emailCampaignDeliveries.push({
        campaignId: campaign.id,
        type: campaign.type,
        inscriptionId,
        email: email.trim(),
        status: 'sent',
        sentAt: campaign.completedAt || campaign.createdAt,
      });
      deliveryKeys.add(key);
    }
  }

  return normalized;
}

function readLegacyDatabase(): DbSchema | undefined {
  if (!fs.existsSync(DB_FILE)) return undefined;
  return normalizeDatabase(JSON.parse(fs.readFileSync(DB_FILE, 'utf-8')));
}

async function loadDatabase(): Promise<DbSchema> {
  if (MONGODB_URI) {
    const collection = await getMongoCollection();
    const stored = await collection.findOne({ _id: MONGO_STATE_ID });
    if (stored) {
      const { _id: _storedId, ...db } = stored;
      return readDatabaseState(db);
    }

    const initial = readLegacyDatabase() ?? getInitialData();
    try {
      await collection.insertOne({ ...initial, _id: MONGO_STATE_ID });
      return initial;
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const concurrentSeed = await collection.findOne({ _id: MONGO_STATE_ID });
      if (!concurrentSeed) throw error;
      const { _id: _storedId, ...db } = concurrentSeed;
      return readDatabaseState(db);
    }
  }

  if (process.env.VERCEL) {
    throw new Error('Falta configurar MONGODB_URI en las variables de entorno de Vercel.');
  }

  const legacy = readLegacyDatabase();
  if (legacy) return legacy;

  const initial = getInitialData();
  await saveDatabase(initial);
  return initial;
}

function readDatabaseState(value: unknown): DbSchema {
  return normalizeDatabase(value);
}

async function saveDatabase(db: DbSchema): Promise<void> {
  if (MONGODB_URI) {
    const collection = await getMongoCollection();
    await collection.replaceOne(
      { _id: MONGO_STATE_ID },
      { ...db },
      { upsert: true }
    );
    return;
  }

  if (process.env.VERCEL) {
    throw new Error('Falta configurar MONGODB_URI en las variables de entorno de Vercel.');
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf-8');
}

function getRequestDatabase(req: Request): DbSchema {
  const db = (req as DbRequest).db;
  if (!db) throw new Error('No se cargó la base de datos para esta solicitud.');
  return db;
}

function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function logAudit(db: DbSchema, user: { name: string; id: string }, action: string, recordType: string, recordId: string, details: string) {
  const log = {
    id: `log-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    userName: user.name,
    userId: user.id,
    action,
    recordType,
    recordId,
    details,
    timestamp: new Date().toISOString()
  };
  db.auditLogs.unshift(log);
}

// Auth Middleware
interface AuthRequest extends Request {
  db?: DbSchema;
  user?: {
    id: string;
    username: string;
    name: string;
    role: 'ADMIN' | 'FUNCIONARIO';
  };
}

interface DbRequest extends Request {
  db?: DbSchema;
}

app.use('/api', asyncHandler(async (req, _res, next) => {
  (req as DbRequest).db = await loadDatabase();
  next();
}));

function getJwtSecret(): string {
  if (!JWT_SECRET) {
    throw new Error('Falta configurar AUTH_SECRET (o JWT_SECRET) en las variables de entorno.');
  }
  return JWT_SECRET;
}

function authenticateToken(req: AuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Acceso no autorizado. Debe iniciar sesión.' });
  }

  jwt.verify(token, getJwtSecret(), (err: any, decoded: any) => {
    if (err) {
      return res.status(403).json({ error: 'Sesión expirada o token inválido.' });
    }
    req.user = decoded;
    next();
  });
}

// ======================== API ROUTES ========================

app.get('/api/health', (req: Request, res: Response) => {
  const db = getRequestDatabase(req);
  res.json({
    ok: true,
    database: {
      connected: true,
      provider: MONGODB_URI ? 'MongoDB' : 'JSON local',
      institutions: db.institutions.length,
      grades: db.grades.length,
      busStops: db.busStops.length
    }
  });
});

// 1. Public Configuration Route
app.get('/api/public/config', (req: Request, res: Response) => {
  const db = getRequestDatabase(req);
  res.json({
    vigencia: 2027,
    municipio: 'Nobsa',
    departamento: 'Boyacá',
    busStops: db.busStops.filter((b: any) => b.active),
    institutions: db.institutions.filter((i: any) => i.active),
    grades: db.grades,
    authorizationText: "De conformidad con la Ley 1581 de 2012, autorizo a la Alcaldía Municipal de Nobsa para recolectar y tratar los datos personales suministrados en este formulario, con el fin de identificar a los estudiantes interesados en continuar con el servicio de transporte escolar durante la vigencia 2027, garantizando la protección y confidencialidad de la información."
  });
});

app.post('/api/public/inscriptions/search', (req: Request, res: Response) => {
  const db = getRequestDatabase(req);
  res.setHeader('Cache-Control', 'no-store');
  const documentNumber = typeof req.body?.documentNumber === 'string'
    ? req.body.documentNumber.trim()
    : '';

  if (!documentNumber || documentNumber.length > 50) {
    return res.status(400).json({ error: 'Ingrese un número de documento válido.' });
  }

  const normalizedDocument = documentNumber.toLocaleLowerCase('es-CO');
  const inscription = db.inscriptions.find((record: any) =>
    record.status === 'CONTINUA' &&
    typeof record.student?.documentNumber === 'string' &&
    record.student.documentNumber.trim().toLocaleLowerCase('es-CO') === normalizedDocument
  );

  if (!inscription) {
    return res.status(404).json({ error: 'No encontramos un comprobante de inscripción con ese documento.' });
  }

  const publicInscription = { ...inscription };
  delete publicInscription.editVerification;
  delete publicInscription.editCodeSentAt;
  delete publicInscription.editTokenHash;
  delete publicInscription.editTokenExpiresAt;
  return res.json({ inscription: publicInscription });
});

function findContinuingInscription(db: DbSchema, documentNumber: string) {
  const normalizedDocument = documentNumber.trim().toLocaleLowerCase('es-CO');
  return db.inscriptions.find((record: any) =>
    record.status === 'CONTINUA' &&
    typeof record.student?.documentNumber === 'string' &&
    record.student.documentNumber.trim().toLocaleLowerCase('es-CO') === normalizedDocument
  );
}

function hashEditCredential(recordId: string, credential: string) {
  return createHmac('sha256', getJwtSecret())
    .update(`${recordId}:${credential}`)
    .digest('hex');
}

function matchesEditCredential(recordId: string, credential: string, expectedHash: string) {
  if (!/^[0-9a-f]{64}$/i.test(expectedHash)) return false;
  const actual = Buffer.from(hashEditCredential(recordId, credential), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function getSmtpSettings() {
  const gmailUser = process.env.GMAIL_USER?.trim();
  const gmailAppPassword = process.env.GMAIL_APP_PASSWORD?.replace(/\s/g, '');
  if (gmailUser && gmailAppPassword) {
    return {
      provider: 'gmail' as const,
      auth: { user: gmailUser, pass: gmailAppPassword },
      from: process.env.RESEND_FROM_EMAIL?.trim() || gmailUser,
    };
  }

  const host = process.env.SMTP_HOST?.trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER?.trim();
  const password = process.env.SMTP_PASSWORD;
  const from = process.env.SMTP_FROM?.trim() || user;

  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !user || !password || !from) {
    return undefined;
  }

  return {
    provider: 'smtp' as const,
    host,
    port,
    secure: process.env.SMTP_SECURE === 'true' || port === 465,
    auth: { user, pass: password },
    from,
  };
}

let cachedMailTransporter: {
  key: string;
  transporter: ReturnType<typeof nodemailer.createTransport>;
} | undefined;

function createMailTransporter(settings: NonNullable<ReturnType<typeof getSmtpSettings>>) {
  const cacheKey = settings.provider === 'gmail'
    ? `gmail:${settings.auth.user}`
    : `smtp:${settings.host}:${settings.port}:${settings.auth.user}`;
  if (cachedMailTransporter?.key === cacheKey) {
    return cachedMailTransporter.transporter;
  }

  cachedMailTransporter?.transporter.close();
  const transporter = settings.provider === 'gmail'
    ? nodemailer.createTransport({
        service: 'gmail',
        auth: settings.auth,
        pool: true,
        maxConnections: 1,
        maxMessages: 100,
      })
    : nodemailer.createTransport({
        host: settings.host,
        port: settings.port,
        secure: settings.secure,
        auth: settings.auth,
        pool: true,
        maxConnections: 1,
        maxMessages: 100,
      });
  cachedMailTransporter = { key: cacheKey, transporter };
  return transporter;
}

app.post('/api/public/inscriptions/edit/request-code', asyncHandler(async (req, res) => {
  const db = getRequestDatabase(req);
  res.setHeader('Cache-Control', 'no-store');
  const documentNumber = typeof req.body?.documentNumber === 'string'
    ? req.body.documentNumber.trim()
    : '';

  if (!documentNumber || documentNumber.length > 50) {
    return res.status(400).json({ error: 'Ingrese un número de documento válido.' });
  }

  const record = findContinuingInscription(db, documentNumber);
  if (!record || !record.guardian?.email) {
    return res.status(202).json({
      message: 'Si el registro tiene un correo de acudiente válido, recibirá allí un código de verificación.',
    });
  }
  if (findEmailSuppression(db, record.guardian.email)) {
    return res.status(409).json({
      error: 'El correo registrado está bloqueado por un reporte de entrega fallida. Contacte a la Alcaldía para actualizarlo.',
    });
  }

  const smtp = getSmtpSettings();
  if (!smtp) {
    return res.status(503).json({
      error: 'El envío de códigos no está configurado. La Alcaldía debe configurar SMTP para habilitar la edición.',
    });
  }

  const now = Date.now();
  const previousSentAt = Number(record.editCodeSentAt);
  if (Number.isFinite(previousSentAt) && now - previousSentAt < EDIT_CODE_RESEND_DELAY_MS) {
    return res.status(429).json({ error: 'Espere diez minutos antes de solicitar otro código.' });
  }

  const code = String(randomInt(100000, 1000000));
  record.editVerification = {
    codeHash: hashEditCredential(record.id, code),
    expiresAt: now + EDIT_CODE_LIFETIME_MS,
    sentAt: now,
    attempts: 0,
  };
  record.editCodeSentAt = now;
  delete record.editTokenHash;
  delete record.editTokenExpiresAt;
  await saveDatabase(db);

  try {
    await createMailTransporter(smtp).sendMail({
      from: smtp.from,
      to: record.guardian.email,
      subject: 'Código para editar la inscripción de transporte escolar 2027',
      text: `Su código de verificación es ${code}. Vence en 10 minutos. Si no solicitó este cambio, ignore este mensaje.`,
      html: `<p>Su código para editar la inscripción de transporte escolar 2027 es:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p><p>El código vence en 10 minutos. Si no solicitó este cambio, ignore este mensaje.</p>`,
    });
  } catch (error) {
    delete record.editVerification;
    await saveDatabase(db);
    console.error('No se pudo enviar el código de edición por SMTP:', error);
    return res.status(502).json({ error: 'No fue posible enviar el código al correo registrado. Intente más tarde.' });
  }

  return res.status(202).json({
    message: 'Si el registro tiene un correo de acudiente válido, recibirá allí un código de verificación.',
  });
}));

app.post('/api/public/inscriptions/edit/verify-code', asyncHandler(async (req, res) => {
  const db = getRequestDatabase(req);
  res.setHeader('Cache-Control', 'no-store');
  const documentNumber = typeof req.body?.documentNumber === 'string'
    ? req.body.documentNumber.trim()
    : '';
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';

  if (!documentNumber || documentNumber.length > 50 || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'Ingrese el documento y el código de seis dígitos recibido.' });
  }

  const record = findContinuingInscription(db, documentNumber);
  const verification = record?.editVerification;
  if (!record || !verification) {
    return res.status(400).json({ error: 'El código no es válido o ya venció. Solicite uno nuevo.' });
  }

  const codeExpiresAt = Number(verification.expiresAt);
  if (!Number.isFinite(codeExpiresAt) || Date.now() >= codeExpiresAt) {
    delete record.editVerification;
    await saveDatabase(db);
    return res.status(400).json({ error: 'El código venció. Solicite uno nuevo.' });
  }

  if (verification.attempts >= MAX_EDIT_CODE_ATTEMPTS) {
    delete record.editVerification;
    await saveDatabase(db);
    return res.status(429).json({ error: 'Se agotaron los intentos. Solicite un código nuevo.' });
  }

  if (!matchesEditCredential(record.id, code, verification.codeHash)) {
    verification.attempts += 1;
    if (verification.attempts >= MAX_EDIT_CODE_ATTEMPTS) {
      delete record.editVerification;
      await saveDatabase(db);
      return res.status(429).json({ error: 'Se agotaron los intentos. Solicite un código nuevo después de diez minutos.' });
    }
    await saveDatabase(db);
    return res.status(400).json({ error: 'El código ingresado no es válido.' });
  }

  const editToken = randomBytes(32).toString('hex');
  record.editTokenHash = hashEditCredential(record.id, editToken);
  record.editTokenExpiresAt = Date.now() + EDIT_TOKEN_LIFETIME_MS;
  delete record.editVerification;
  await saveDatabase(db);

  return res.json({ editToken });
}));

app.put('/api/public/inscriptions/edit', asyncHandler(async (req, res) => {
  const db = getRequestDatabase(req);
  res.setHeader('Cache-Control', 'no-store');
  const documentNumber = typeof req.body?.documentNumber === 'string'
    ? req.body.documentNumber.trim()
    : '';
  const editToken = typeof req.body?.editToken === 'string' ? req.body.editToken : '';
  const { student, guardian } = req.body || {};

  if (
    !documentNumber || documentNumber.length > 50 || !editToken ||
    !student || typeof student !== 'object' || Array.isArray(student) ||
    !guardian || typeof guardian !== 'object' || Array.isArray(guardian)
  ) {
    return res.status(400).json({ error: 'Faltan datos para actualizar la inscripción.' });
  }

  const record = findContinuingInscription(db, documentNumber);
  const editTokenExpiresAt = Number(record?.editTokenExpiresAt);
  if (!record || !record.editTokenHash || !Number.isFinite(editTokenExpiresAt) || Date.now() >= editTokenExpiresAt) {
    return res.status(403).json({ error: 'La autorización de edición venció. Verifique nuevamente su correo.' });
  }
  if (!matchesEditCredential(record.id, editToken, record.editTokenHash)) {
    return res.status(403).json({ error: 'La autorización de edición no es válida.' });
  }

  const studentName = typeof student.fullName === 'string' ? student.fullName.trim() : '';
  const studentDocument = typeof student.documentNumber === 'string' ? student.documentNumber.trim() : '';
  const studentInstitution = typeof student.institution === 'string' ? student.institution.trim() : '';
  const studentGrade = typeof student.grade === 'string' ? student.grade.trim() : '';
  const studentVereda = typeof student.vereda === 'string' ? student.vereda.trim() : '';
  const studentTypeOther = typeof student.documentTypeOther === 'string' ? student.documentTypeOther.trim() : '';
  const studentSisbenLevel = typeof student.sisbenLevel === 'string' ? student.sisbenLevel.trim() : '';
  const studentSisbenMunicipality = typeof student.sisbenMunicipality === 'string' ? student.sisbenMunicipality.trim() : '';
  const studentHasSisben = typeof student.hasSisben === 'boolean' ? student.hasSisben : undefined;
  const guardianName = typeof guardian.fullName === 'string' ? guardian.fullName.trim() : '';
  const guardianDocument = typeof guardian.documentNumber === 'string' ? guardian.documentNumber.trim() : '';
  const guardianEmail = typeof guardian.email === 'string' ? guardian.email.trim().toLowerCase() : '';
  const guardianPhone = typeof guardian.phone === 'string' ? guardian.phone.replace(/[\s\-\(\)]/g, '') : '';
  const guardianTypeOther = typeof guardian.documentTypeOther === 'string' ? guardian.documentTypeOther.trim() : '';
  const guardianSisbenLevel = typeof guardian.sisbenLevel === 'string' ? guardian.sisbenLevel.trim() : '';
  const guardianSisbenMunicipality = typeof guardian.sisbenMunicipality === 'string' ? guardian.sisbenMunicipality.trim() : '';
  const guardianHasSisben = typeof guardian.hasSisben === 'boolean' ? guardian.hasSisben : undefined;
  const documentTypes = ['Registro Civil', 'Tarjeta de identidad', 'Cédula de ciudadanía', 'PPT', 'Otro'];

  if (
    !studentName || !studentDocument || studentDocument.length > 50 ||
    !documentTypes.includes(student.documentType) ||
    (student.documentType === 'Otro' && !studentTypeOther) ||
    !studentInstitution || !studentGrade || !studentVereda || studentHasSisben === undefined ||
    !guardianName || !guardianDocument || guardianDocument.length > 50 ||
    !documentTypes.includes(guardian.documentType) ||
    (guardian.documentType === 'Otro' && !guardianTypeOther) ||
    guardianHasSisben === undefined
  ) {
    return res.status(400).json({ error: 'Complete los datos obligatorios del estudiante y del acudiente.' });
  }

  if (studentHasSisben && (!studentSisbenLevel || !studentSisbenMunicipality)) {
    return res.status(400).json({ error: 'Complete el nivel y municipio SISBÉN del estudiante.' });
  }
  if (guardianHasSisben && (!guardianSisbenLevel || !guardianSisbenMunicipality)) {
    return res.status(400).json({ error: 'Complete el nivel y municipio SISBÉN del acudiente.' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guardianEmail)) {
    return res.status(400).json({ error: 'Ingrese un correo electrónico válido para el acudiente.' });
  }
  if (!/^\d{7,10}$/.test(guardianPhone)) {
    return res.status(400).json({ error: 'Ingrese un teléfono válido de Colombia (7 a 10 dígitos).' });
  }

  const duplicateDocument = db.inscriptions.some((candidate: any) =>
    candidate.id !== record.id &&
    candidate.status === 'CONTINUA' &&
    candidate.student?.documentNumber?.trim().toLocaleLowerCase('es-CO') === studentDocument.toLocaleLowerCase('es-CO')
  );
  if (duplicateDocument) {
    return res.status(409).json({ error: 'Ya existe otra inscripción con ese documento de estudiante.' });
  }

  const selectedStop = db.busStops.find((stop: any) => stop.id === student.busStopId && stop.active);
  const selectedInstitution = db.institutions.find((institution: any) =>
    institution.fullName === studentInstitution && institution.active
  );
  if (!selectedStop || !selectedInstitution) {
    return res.status(400).json({ error: 'Seleccione un paradero y una institución válidos.' });
  }
  const validStopsForVereda = getTransportStopNames(studentVereda)
    .map(normalizeTransportName);
  if (
    !validStopsForVereda.includes(normalizeTransportName(selectedStop.name)) ||
    gradeCodeFromLabel(studentGrade) === undefined ||
    getTransportDestinations(studentVereda, studentGrade, studentInstitution).length === 0
  ) {
    return res.status(400).json({ error: 'La combinación de vereda, grado y paradero no corresponde a una ruta válida.' });
  }

  record.student = {
    ...record.student,
    fullName: studentName,
    documentType: student.documentType,
    documentTypeOther: student.documentType === 'Otro' ? studentTypeOther : undefined,
    documentNumber: studentDocument,
    institution: selectedInstitution.fullName,
    grade: studentGrade,
    vereda: studentVereda,
    hasSisben: studentHasSisben,
    sisbenLevel: studentHasSisben ? studentSisbenLevel : undefined,
    sisbenMunicipality: studentHasSisben ? studentSisbenMunicipality : undefined,
    busStopId: selectedStop.id,
    busStopName: selectedStop.name,
    vigencia: 2027,
  };
  record.guardian = {
    ...record.guardian,
    fullName: guardianName,
    documentType: guardian.documentType,
    documentTypeOther: guardian.documentType === 'Otro' ? guardianTypeOther : undefined,
    documentNumber: guardianDocument,
    hasSisben: guardianHasSisben,
    sisbenLevel: guardianHasSisben ? guardianSisbenLevel : undefined,
    sisbenMunicipality: guardianHasSisben ? guardianSisbenMunicipality : undefined,
    email: guardianEmail,
    phone: guardianPhone,
  };
  record.notes = typeof student.notes === 'string' ? student.notes.trim() : record.notes;
  record.updatedAt = new Date().toISOString();
  delete record.editTokenHash;
  delete record.editTokenExpiresAt;
  delete record.editCodeSentAt;
  logAudit(
    db,
    { name: 'Portal Ciudadano', id: 'portal-publico' },
    'ACTUALIZACION_PUBLICA_INSCRIPCION',
    'INSCRIPCION',
    record.id,
    'El acudiente actualizó la información tras verificar el código enviado a su correo registrado.'
  );
  await saveDatabase(db);

  return res.json({ success: true, inscription: record });
}));

// 2. Public Inscription Submission Route
app.post('/api/inscriptions', asyncHandler(async (req, res) => {
  const db = getRequestDatabase(req);
  const { status, student, guardian, authorization, declinationDetails } = req.body;

  if (!status || (status !== 'CONTINUA' && status !== 'NO_CONTINUA')) {
    return res.status(400).json({ error: 'Debe especificar si el estudiante desea continuar o no.' });
  }

  // Handle case: "No, no desea continuar"
  if (status === 'NO_CONTINUA') {
    const code = `NOBSA-2027-DESC-${String(db.nextSequentialId).padStart(5, '0')}`;
    db.nextSequentialId += 1;

    const record = {
      id: code,
      status: 'NO_CONTINUA',
      declinationDetails: {
        studentFullName: declinationDetails?.studentFullName || 'No especificado',
        documentNumber: declinationDetails?.documentNumber || 'No especificado',
        school: declinationDetails?.school || '',
        reason: declinationDetails?.reason || 'Decisión voluntaria del estudiante / acudiente'
      },
      createdAt: new Date().toISOString()
    };

    db.inscriptions.unshift(record);
    logAudit(db, { name: 'Portal Ciudadano', id: 'portal-publico' }, 'REGISTRO_NO_CONTINUIDAD', 'INSCRIPCION', code, `Registro de no continuidad para el servicio 2027 (${record.declinationDetails.studentFullName}).`);
    await saveDatabase(db);

    return res.status(201).json({
      success: true,
      message: 'Respuesta registrada correctamente. Gracias por notificar a la Alcaldía Municipal de Nobsa.',
      record
    });
  }

  // Handle case: "Sí, desea continuar" - Full Form Validations
  if (!authorization || !authorization.accepted) {
    return res.status(400).json({ error: 'Es obligatorio aceptar la autorización para el tratamiento de datos personales conforme a la Ley 1581 de 2012.' });
  }

  // Validate student
  if (!student) {
    return res.status(400).json({ error: 'Falta la información del estudiante.' });
  }

  const studentName = (student.fullName || '').trim();
  const studentDocType = (student.documentType || '').trim();
  const studentDocNum = (student.documentNumber || '').trim();
  const institution = (student.institution || '').trim();
  const grade = (student.grade || '').trim();
  const vereda = (student.vereda || '').trim();
  const busStopId = (student.busStopId || '').trim();

  if (!studentName) {
    return res.status(400).json({ error: 'Los nombres y apellidos completos del estudiante son obligatorios.' });
  }
  if (!studentDocType) {
    return res.status(400).json({ error: 'El tipo de documento de identidad del estudiante es obligatorio.' });
  }
  if (studentDocType === 'Otro' && !student.documentTypeOther?.trim()) {
    return res.status(400).json({ error: 'Especifique el tipo de documento del estudiante.' });
  }
  if (!studentDocNum) {
    return res.status(400).json({ error: 'El número de documento del estudiante es obligatorio.' });
  }
  if (!institution) {
    return res.status(400).json({ error: 'La institución educativa es obligatoria.' });
  }
  if (!grade) {
    return res.status(400).json({ error: 'El grado del estudiante es obligatorio.' });
  }

  // SISBÉN student validation
  if (student.hasSisben) {
    if (!student.sisbenLevel || !student.sisbenLevel.trim()) {
      return res.status(400).json({ error: 'El nivel de SISBÉN del estudiante es obligatorio si marcó que sí cuenta con SISBÉN.' });
    }
    if (!student.sisbenMunicipality || !student.sisbenMunicipality.trim()) {
      return res.status(400).json({ error: 'El municipio del SISBÉN del estudiante es obligatorio.' });
    }
  }

  // Paradero validation
  if (!busStopId) {
    return res.status(400).json({ error: 'Debe seleccionar el paradero donde el estudiante abordará el transporte.' });
  }

  const selectedStop = db.busStops.find((b: any) => b.id === busStopId);
  if (!selectedStop) {
    return res.status(400).json({ error: 'El paradero seleccionado no es válido.' });
  }
  if (!vereda) {
    return res.status(400).json({ error: 'Debe seleccionar la vereda del estudiante.' });
  }

  // Guardian validation
  if (!guardian) {
    return res.status(400).json({ error: 'Falta la información del acudiente.' });
  }

  const guardianName = (guardian.fullName || '').trim();
  const guardianDocType = (guardian.documentType || '').trim();
  const guardianDocNum = (guardian.documentNumber || '').trim();
  const guardianEmail = (guardian.email || '').trim().toLowerCase();
  const guardianPhone = (guardian.phone || '').trim();

  if (!guardianName) {
    return res.status(400).json({ error: 'Los nombres y apellidos del acudiente son obligatorios.' });
  }
  if (!guardianDocType) {
    return res.status(400).json({ error: 'El tipo de documento del acudiente es obligatorio.' });
  }
  if (guardianDocType === 'Otro' && !guardian.documentTypeOther?.trim()) {
    return res.status(400).json({ error: 'Especifique el tipo de documento del acudiente.' });
  }
  if (!guardianDocNum) {
    return res.status(400).json({ error: 'El número de documento del acudiente es obligatorio.' });
  }

  // SISBÉN guardian validation
  if (guardian.hasSisben) {
    if (!guardian.sisbenLevel || !guardian.sisbenLevel.trim()) {
      return res.status(400).json({ error: 'El nivel de SISBÉN del acudiente es obligatorio si cuenta con SISBÉN.' });
    }
    if (!guardian.sisbenMunicipality || !guardian.sisbenMunicipality.trim()) {
      return res.status(400).json({ error: 'El municipio del SISBÉN del acudiente es obligatorio.' });
    }
  }

  // Email format validation
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!guardianEmail || !emailRegex.test(guardianEmail)) {
    return res.status(400).json({ error: 'Ingrese un correo electrónico válido para el acudiente.' });
  }

  // Colombian phone validation (digits, between 7 and 10 digits)
  const cleanPhone = guardianPhone.replace(/[\s\-\(\)]/g, '');
  if (!cleanPhone || !/^\d{7,10}$/.test(cleanPhone)) {
    return res.status(400).json({ error: 'Ingrese un número telefónico o celular válido de Colombia (ej. 3123456789).' });
  }

  // Check duplicate registration for Vigencia 2027 by student document
  const normalizedDoc = studentDocNum.toLowerCase();
  const existing = db.inscriptions.find((insc: any) => 
    insc.status === 'CONTINUA' && 
    insc.student?.documentNumber?.toLowerCase() === normalizedDoc
  );

  if (existing) {
    return res.status(409).json({
      error: `Ya existe una inscripción registrada para la vigencia 2027 con el documento de identidad ${studentDocNum} a nombre de ${existing.student.fullName}. Código: ${existing.id}`
    });
  }

  // Generate unique code: NOBSA-2027-TRP-XXXXX
  const inscriptionCode = `NOBSA-2027-TRP-${String(db.nextSequentialId).padStart(5, '0')}`;
  db.nextSequentialId += 1;

  const now = new Date().toISOString();

  const newInscription = {
    id: inscriptionCode,
    status: 'CONTINUA',
    student: {
      id: `std-${Date.now()}`,
      fullName: studentName,
      documentType: studentDocType,
      documentTypeOther: studentDocType === 'Otro' ? student.documentTypeOther?.trim() : undefined,
      documentNumber: studentDocNum,
      institution,
      grade,
      vereda,
      hasSisben: !!student.hasSisben,
      sisbenLevel: student.hasSisben ? student.sisbenLevel?.trim() : undefined,
      sisbenMunicipality: student.hasSisben ? student.sisbenMunicipality?.trim() : undefined,
      busStopId: selectedStop.id,
      busStopName: selectedStop.name,
      vigencia: 2027,
      createdAt: now
    },
    guardian: {
      id: `grd-${Date.now()}`,
      fullName: guardianName,
      documentType: guardianDocType,
      documentTypeOther: guardianDocType === 'Otro' ? guardian.documentTypeOther?.trim() : undefined,
      documentNumber: guardianDocNum,
      hasSisben: !!guardian.hasSisben,
      sisbenLevel: guardian.hasSisben ? guardian.sisbenLevel?.trim() : undefined,
      sisbenMunicipality: guardian.hasSisben ? guardian.sisbenMunicipality?.trim() : undefined,
      email: guardianEmail,
      phone: cleanPhone
    },
    authorization: {
      accepted: true,
      acceptedAt: now,
      policyVersion: '1.0-Ley1581'
    },
    createdAt: now,
    notes: student.notes || ''
  };

  db.inscriptions.unshift(newInscription);
  logAudit(
    db, 
    { name: 'Portal Ciudadano', id: 'portal-publico' }, 
    'NUEVA_INSCRIPCION', 
    'INSCRIPCION', 
    inscriptionCode, 
    `Inscripción registrada para el estudiante ${studentName} (${studentDocNum}) en paradero ${selectedStop.name}.`
  );
  await saveDatabase(db);

  return res.status(201).json({
    success: true,
    message: 'Inscripción registrada exitosamente',
    inscription: newInscription
  });
}));

// 3. Admin Authentication Route
app.post('/api/admin/login', asyncHandler(async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Usuario y contraseña requeridos.' });
  }

  const db = getRequestDatabase(req);
  const user = db.users.find((u: any) => u.username.toLowerCase() === username.trim().toLowerCase() && u.active);

  if (!user) {
    return res.status(401).json({ error: 'Credenciales inválidas o usuario inactivo.' });
  }

  const match = bcrypt.compareSync(password, user.passwordHash);
  if (!match) {
    return res.status(401).json({ error: 'Credenciales inválidas.' });
  }

  const tokenPayload = {
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role
  };

  const token = jwt.sign(tokenPayload, getJwtSecret(), { expiresIn: '8h' });

  logAudit(db, user, 'INICIO_SESION', 'USUARIO', user.id, `Inicio de sesión exitoso del usuario ${user.username} (${user.role}).`);
  await saveDatabase(db);

  res.json({
    token,
    user: tokenPayload
  });
}));

// 4. Admin Current Profile Route
app.get('/api/admin/me', authenticateToken, (req: AuthRequest, res: Response) => {
  res.json({ user: req.user });
});

// 5. Admin Dashboard Statistics Route
app.get('/api/admin/dashboard', authenticateToken, (req: AuthRequest, res: Response) => {
  const db = getRequestDatabase(req);
  const total = db.inscriptions.length;
  const continuing = db.inscriptions.filter((i: any) => i.status === 'CONTINUA');
  const notContinuing = db.inscriptions.filter((i: any) => i.status === 'NO_CONTINUA');

  // Distribution by Institution
  const institutionMap: Record<string, number> = {};
  continuing.forEach((i: any) => {
    const inst = i.student?.institution || 'Sin asignar';
    institutionMap[inst] = (institutionMap[inst] || 0) + 1;
  });
  const byInstitution = Object.entries(institutionMap)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  // Distribution by Grade
  const gradeMap: Record<string, number> = {};
  continuing.forEach((i: any) => {
    const gr = i.student?.grade || 'Sin asignar';
    gradeMap[gr] = (gradeMap[gr] || 0) + 1;
  });
  const byGrade = Object.entries(gradeMap)
    .map(([grade, count]) => ({ grade, count }))
    .sort((a, b) => b.count - a.count);

  // Distribution by Bus Stop
  const stopMap: Record<string, { id: string; name: string; count: number }> = {};
  db.busStops.forEach((stop: any) => {
    stopMap[stop.id] = { id: stop.id, name: stop.name, count: 0 };
  });
  continuing.forEach((i: any) => {
    const stopId = i.student?.busStopId;
    if (stopId && stopMap[stopId]) {
      stopMap[stopId].count += 1;
    }
  });
  const byBusStop = Object.values(stopMap)
    .filter(s => s.count > 0 || true)
    .sort((a, b) => b.count - a.count);

  res.json({
    totalInscriptions: total,
    continuingCount: continuing.length,
    notContinuingCount: notContinuing.length,
    byInstitution,
    byGrade,
    byBusStop,
    recentInscriptions: db.inscriptions.slice(0, 10)
  });
});

// 6. Admin Inscriptions Management Route
app.get('/api/admin/inscriptions', authenticateToken, (req: AuthRequest, res: Response) => {
  const db = getRequestDatabase(req);
  const { search, institution, grade, busStopId, status } = req.query;

  let results = [...db.inscriptions];

  if (status && status !== 'ALL') {
    results = results.filter((i: any) => i.status === status);
  }

  if (institution) {
    results = results.filter((i: any) => i.student?.institution === institution);
  }

  if (grade) {
    results = results.filter((i: any) => i.student?.grade === grade);
  }

  if (busStopId) {
    results = results.filter((i: any) => i.student?.busStopId === busStopId);
  }

  if (search && typeof search === 'string') {
    const q = search.trim().toLowerCase();
    results = results.filter((i: any) => {
      const studentName = i.student?.fullName?.toLowerCase() || '';
      const studentDoc = i.student?.documentNumber?.toLowerCase() || '';
      const guardianName = i.guardian?.fullName?.toLowerCase() || '';
      const code = i.id?.toLowerCase() || '';
      const decName = i.declinationDetails?.studentFullName?.toLowerCase() || '';
      const decDoc = i.declinationDetails?.documentNumber?.toLowerCase() || '';
      return (
        studentName.includes(q) ||
        studentDoc.includes(q) ||
        guardianName.includes(q) ||
        code.includes(q) ||
        decName.includes(q) ||
        decDoc.includes(q)
      );
    });
  }

  res.json({
    count: results.length,
    inscriptions: results
  });
});

// 7. Get Single Inscription with Details
app.get('/api/admin/inscriptions/:id', authenticateToken, (req: AuthRequest, res: Response) => {
  const db = getRequestDatabase(req);
  const found = db.inscriptions.find((i: any) => i.id === req.params.id);
  if (!found) {
    return res.status(404).json({ error: 'Inscripción no encontrada.' });
  }

  // Also include audit entries for this record
  const recordLogs = db.auditLogs.filter((l: any) => l.recordId === req.params.id);

  res.json({
    inscription: found,
    history: recordLogs
  });
});

// 8. Update Inscription (Authorized Admin/Funcionario)
app.put('/api/admin/inscriptions/:id', authenticateToken, asyncHandler(async (req, res) => {
  const db = getRequestDatabase(req);
  const index = db.inscriptions.findIndex((i: any) => i.id === req.params.id);
  if (index === -1) {
    return res.status(404).json({ error: 'Inscripción no encontrada.' });
  }

  const existing = db.inscriptions[index];
  const { student, guardian, notes } = req.body;

  // Track modification
  const beforeParadero = existing.student?.busStopName;
  const beforeGrade = existing.student?.grade;
  const beforeInst = existing.student?.institution;
  const updatedStopId = student?.busStopId || existing.student?.busStopId;
  const updatedStop = db.busStops.find((stop: any) => stop.id === updatedStopId);
  const updatedGrade = student?.grade || existing.student?.grade;
  const updatedVereda = student?.vereda || existing.student?.vereda;

  if (student) {
    existing.student = {
      ...existing.student,
      fullName: student.fullName || existing.student?.fullName,
      documentType: student.documentType || existing.student?.documentType,
      documentTypeOther: student.documentTypeOther,
      documentNumber: student.documentNumber || existing.student?.documentNumber,
      institution: student.institution || existing.student?.institution,
      grade: student.grade || existing.student?.grade,
      vereda: updatedVereda,
      hasSisben: student.hasSisben !== undefined ? student.hasSisben : existing.student?.hasSisben,
      sisbenLevel: student.sisbenLevel,
      sisbenMunicipality: student.sisbenMunicipality,
      busStopId: updatedStopId,
      busStopName: updatedStop?.name || student.busStopName || existing.student?.busStopName,
    };
    delete (existing.student as any).destination;
  }

  if (guardian) {
    existing.guardian = {
      ...existing.guardian,
      fullName: guardian.fullName || existing.guardian?.fullName,
      documentType: guardian.documentType || existing.guardian?.documentType,
      documentTypeOther: guardian.documentTypeOther,
      documentNumber: guardian.documentNumber || existing.guardian?.documentNumber,
      hasSisben: guardian.hasSisben !== undefined ? guardian.hasSisben : existing.guardian?.hasSisben,
      sisbenLevel: guardian.sisbenLevel,
      sisbenMunicipality: guardian.sisbenMunicipality,
      email: guardian.email || existing.guardian?.email,
      phone: guardian.phone || existing.guardian?.phone
    };
  }

  if (notes !== undefined) {
    existing.notes = notes;
  }

  existing.updatedAt = new Date().toISOString();
  db.inscriptions[index] = existing;

  logAudit(
    db, 
    (req as AuthRequest).user!, 
    'EDICION_INSCRIPCION', 
    'INSCRIPCION', 
    existing.id, 
    `Modificación de registro ${existing.id}. Paradero: ${beforeParadero} -> ${existing.student?.busStopName}. Grado: ${beforeGrade} -> ${existing.student?.grade}. Institución: ${beforeInst} -> ${existing.student?.institution}.`
  );
  await saveDatabase(db);

  res.json({
    success: true,
    message: 'Inscripción actualizada correctamente.',
    inscription: existing
  });
}));

// 9. Bus Stops Management Routes
app.get('/api/admin/bus-stops', authenticateToken, (req: AuthRequest, res: Response) => {
  const db = getRequestDatabase(req);
  // Count students per stop
  const counts: Record<string, number> = {};
  db.inscriptions.forEach((i: any) => {
    if (i.status === 'CONTINUA' && i.student?.busStopId) {
      counts[i.student.busStopId] = (counts[i.student.busStopId] || 0) + 1;
    }
  });

  const stops = db.busStops.map((stop: any) => ({
    ...stop,
    studentCount: counts[stop.id] || 0
  }));

  res.json({ busStops: stops });
});

app.post('/api/admin/bus-stops', authenticateToken, asyncHandler(async (req, res) => {
  const { name, operationalNote } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'El nombre del paradero es obligatorio.' });
  }

  const db = getRequestDatabase(req);
  const nextOrder = db.busStops.length + 1;
  const newStop = {
    id: `stop-${Date.now()}`,
    orderNumber: nextOrder,
    name: name.trim(),
    operationalNote: operationalNote ? operationalNote.trim() : '',
    active: true
  };

  db.busStops.push(newStop);
  logAudit(db, (req as AuthRequest).user!, 'CREAR_PARADERO', 'PARADERO', newStop.id, `Nuevo paradero creado: ${newStop.name}.`);
  await saveDatabase(db);

  res.status(201).json({ success: true, busStop: newStop });
}));

app.put('/api/admin/bus-stops/:id', authenticateToken, asyncHandler(async (req, res) => {
  const db = getRequestDatabase(req);
  const index = db.busStops.findIndex((b: any) => b.id === req.params.id);
  if (index === -1) {
    return res.status(404).json({ error: 'Paradero no encontrado.' });
  }

  const { name, operationalNote, active, orderNumber } = req.body;
  const stop = db.busStops[index];
  const oldName = stop.name;

  if (name !== undefined) stop.name = name.trim();
  if (operationalNote !== undefined) stop.operationalNote = operationalNote.trim();
  if (active !== undefined) stop.active = !!active;
  if (orderNumber !== undefined) stop.orderNumber = orderNumber;

  db.busStops[index] = stop;
  logAudit(db, (req as AuthRequest).user!, 'ACTUALIZAR_PARADERO', 'PARADERO', stop.id, `Paradero actualizado: ${oldName} -> ${stop.name}. Estado: ${stop.active ? 'Activo' : 'Inactivo'}.`);
  await saveDatabase(db);

  res.json({ success: true, busStop: stop });
}));

// 10. Institutions Management Routes
app.get('/api/admin/institutions', authenticateToken, (req: AuthRequest, res: Response) => {
  const db = getRequestDatabase(req);
  res.json({ institutions: db.institutions });
});

app.post('/api/admin/institutions', authenticateToken, asyncHandler(async (req, res) => {
  const { name, sede } = req.body;
  if (!name || !sede) {
    return res.status(400).json({ error: 'Nombre y sede son obligatorios.' });
  }
  const db = getRequestDatabase(req);
  const newInst = {
    id: `inst-${Date.now()}`,
    name: name.trim(),
    sede: sede.trim(),
    fullName: `${name.trim()} – ${sede.trim()}`,
    active: true
  };
  db.institutions.push(newInst);
  logAudit(db, (req as AuthRequest).user!, 'CREAR_INSTITUCION', 'INSTITUCION', newInst.id, `Nueva sede creada: ${newInst.fullName}.`);
  await saveDatabase(db);
  res.status(201).json({ success: true, institution: newInst });
}));

app.put('/api/admin/institutions/:id', authenticateToken, asyncHandler(async (req, res) => {
  const db = getRequestDatabase(req);
  const index = db.institutions.findIndex((i: any) => i.id === req.params.id);
  if (index === -1) {
    return res.status(404).json({ error: 'Institución no encontrada.' });
  }
  const { name, sede, active } = req.body;
  const inst = db.institutions[index];
  if (name !== undefined) inst.name = name.trim();
  if (sede !== undefined) inst.sede = sede.trim();
  if (name !== undefined || sede !== undefined) inst.fullName = `${inst.name} – ${inst.sede}`;
  if (active !== undefined) inst.active = !!active;

  db.institutions[index] = inst;
  logAudit(db, (req as AuthRequest).user!, 'ACTUALIZAR_INSTITUCION', 'INSTITUCION', inst.id, `Institución actualizada: ${inst.fullName} (${inst.active ? 'Activa' : 'Inactiva'}).`);
  await saveDatabase(db);
  res.json({ success: true, institution: inst });
}));

// 11. Audit Logs Route
app.get('/api/admin/audit-logs', authenticateToken, (req: AuthRequest, res: Response) => {
  const db = getRequestDatabase(req);
  res.json({ logs: db.auditLogs.slice(0, 100) });
});

function requireStaff(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.user || !['ADMIN', 'FUNCIONARIO'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Esta opción está disponible únicamente para personal autorizado.' });
  }
  next();
}

function isValidEmail(value: unknown): value is string {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function getCommunicationContent(type: 'notice' | 'receipt', test = false) {
  const searchUrl = `${(process.env.PUBLIC_APP_URL || 'https://transporte-nobsa.vercel.app').trim().replace(/\/+$/, '')}/#buscar-comprobante`;
  const emailLayout = (content: string) => `<!doctype html><html lang="es"><body style="margin:0;padding:24px 12px;background-color:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#1e293b">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:620px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden">
        <tr><td style="padding:24px 28px;background-color:#1d4ed8;border-bottom:5px solid #facc15">
          <p style="margin:0;color:#dbeafe;font-size:12px;font-weight:bold;letter-spacing:1px;text-transform:uppercase">Alcaldía Municipal de Nobsa</p>
          <h1 style="margin:8px 0 0;color:#ffffff;font-size:22px;line-height:1.3">Transporte Escolar 2027</h1>
        </td></tr>
        <tr><td style="padding:28px">${content}</td></tr>
        <tr><td style="padding:18px 28px;background-color:#f8fafc;border-top:1px solid #e2e8f0;color:#64748b;font-size:12px;line-height:1.5">
          Mensaje informativo de la Alcaldía Municipal de Nobsa.
        </td></tr>
      </table>
    </td></tr></table>
  </body></html>`;
  if (type === 'notice') {
    const testNotice = test
      ? '<div style="margin-bottom:20px;padding:12px 14px;background-color:#fff7cc;border:1px solid #facc15;border-radius:8px;color:#713f12;font-size:14px"><strong>Correo de prueba:</strong> este mensaje no es una notificación oficial.</div>'
      : '';
    return {
      subject: test ? 'Prueba de correo - Transporte Escolar Nobsa 2027' : 'Información sobre su inscripción de Transporte Escolar 2027',
      text: [
        test ? 'CORREO DE PRUEBA' : 'Buen día, acudiente.',
        'Ya está disponible la opción para descargar el comprobante de inscripción del Programa de Transporte Escolar 2027.',
        `Ingrese a ${searchUrl} y escriba el número de documento del estudiante para realizar la búsqueda y descarga.`,
        'También puede solicitar modificaciones a la información de la inscripción. Para autorizar el cambio, se enviará un código de verificación al correo electrónico registrado del acudiente; deberá ingresar ese código antes de editar.',
        'Atentamente, Alcaldía Municipal de Nobsa.',
      ].join('\n\n'),
      html: emailLayout(`${testNotice}
        <p style="margin:0 0 18px;font-size:16px">Buen día, acudiente.</p>
        <p style="margin:0 0 20px;font-size:15px;line-height:1.6">Ya está disponible la opción para descargar el comprobante de inscripción del Programa de Transporte Escolar 2027.</p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-bottom:14px;background-color:#eff6ff;border:1px solid #bfdbfe;border-radius:10px">
          <tr><td style="padding:18px">
            <h2 style="margin:0 0 8px;color:#1e40af;font-size:16px">Descargue su comprobante</h2>
            <p style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.6">Ingrese el número de documento del estudiante para buscar y descargar el archivo.</p>
            <table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr><td align="center" style="border-radius:7px;background-color:#2563eb">
              <a href="${searchUrl}" style="display:inline-block;padding:12px 18px;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none">Buscar y descargar comprobante</a>
            </td></tr></table>
          </td></tr>
        </table>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f0fdfa;border:1px solid #99f6e4;border-radius:10px">
          <tr><td style="padding:18px">
            <h2 style="margin:0 0 8px;color:#0f766e;font-size:16px">¿Necesita modificar la inscripción?</h2>
            <p style="margin:0;color:#334155;font-size:14px;line-height:1.6">También puede solicitar modificaciones a la información de la inscripción. Para autorizar el cambio, se enviará un código de verificación al correo electrónico registrado del acudiente; deberá ingresar ese código antes de editar.</p>
          </td></tr>
        </table>
        <p style="margin:22px 0 0;color:#475569;font-size:14px;line-height:1.5">Atentamente,<br><strong>Alcaldía Municipal de Nobsa</strong></p>`),
    };
  }

  const testNotice = test
    ? '<div style="margin-bottom:18px;padding:12px 14px;background-color:#fff7cc;border:1px solid #facc15;border-radius:8px;color:#713f12;font-size:14px"><strong>Correo de prueba:</strong> el PDF adjunto es ficticio y no corresponde a una inscripción real.</div>'
    : '';
  return {
    subject: test ? 'Prueba de comprobante PDF - Transporte Escolar Nobsa 2027' : 'Comprobante de inscripción - Transporte Escolar Nobsa 2027',
    text: [
      test ? 'CORREO DE PRUEBA: se adjunta un comprobante ficticio.' : 'Buen día, acudiente. Adjuntamos el comprobante de inscripción del estudiante.',
      'Recuerde llevar este documento impreso y firmado a la oficina de la Secretaría de la Mujer y Programas Sociales de la Alcaldía Municipal de Nobsa, frente al cementerio.',
      'Si ya realizó la descarga y llevó el documento, haga caso omiso de este mensaje.',
      `Puede consultar nuevamente el comprobante en ${searchUrl} con el número de documento del estudiante.`,
      'Atentamente, Alcaldía Municipal de Nobsa.',
    ].join('\n\n'),
    html: emailLayout(`<p style="margin:0 0 18px;font-size:16px">${test ? 'Adjuntamos el comprobante ficticio de prueba.' : 'Buen día, acudiente. Adjuntamos el comprobante de inscripción del estudiante.'}</p>
      ${testNotice}
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-bottom:18px;background-color:#eff6ff;border:1px solid #bfdbfe;border-radius:10px">
        <tr><td style="padding:18px">
          <h2 style="margin:0 0 8px;color:#1e40af;font-size:16px">Recuerde entregar el comprobante</h2>
          <p style="margin:0;color:#334155;font-size:14px;line-height:1.6">Lleve este documento impreso y firmado a la oficina de la Secretaría de la Mujer y Programas Sociales de la Alcaldía Municipal de Nobsa, frente al cementerio.</p>
        </td></tr>
      </table>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-bottom:20px;background-color:#fef3c7;border:2px solid #facc15;border-radius:10px">
        <tr><td style="padding:16px 18px">
          <p style="margin:0;color:#713f12;font-size:15px;line-height:1.6"><strong>ℹ️ Si ya realizó la descarga y llevó el documento, haga caso omiso de este mensaje.</strong></p>
        </td></tr>
      </table>
      <p style="margin:0 0 16px;color:#475569;font-size:14px;line-height:1.6">Puede consultar nuevamente el comprobante con el número de documento del estudiante:</p>
      <table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr><td align="center" style="border-radius:7px;background-color:#2563eb">
        <a href="${searchUrl}" style="display:inline-block;padding:12px 18px;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none">Consultar comprobante</a>
      </td></tr></table>
      <p style="margin:22px 0 0;color:#475569;font-size:14px;line-height:1.5">Atentamente,<br><strong>Alcaldía Municipal de Nobsa</strong></p>`),
  };
}

function createTestInscription(): Inscription {
  const now = new Date().toISOString();
  return {
    id: 'NOBSA-2027-TRP-PRUEBA',
    status: 'CONTINUA',
    student: {
      id: 'std-prueba',
      fullName: 'ESTUDIANTE DE PRUEBA',
      documentType: 'Tarjeta de identidad',
      documentNumber: '0000000000',
      institution: 'Institución Educativa de Prueba',
      grade: 'Primero',
      hasSisben: false,
      busStopId: 'stop-prueba',
      busStopName: 'Paradero de prueba',
      vigencia: 2027,
      createdAt: now,
    },
    guardian: {
      id: 'grd-prueba',
      fullName: 'ACUDIENTE DE PRUEBA',
      documentType: 'Cédula de ciudadanía',
      documentNumber: '0000000000',
      hasSisben: false,
      email: 'prueba@example.com',
      phone: '3000000000',
    },
    createdAt: now,
  };
}

function getCampaignSummary(campaign: EmailCampaign, inscriptions: any[]) {
  const failures = campaign.failures ?? (campaign.failedInscriptionIds || []).map((inscriptionId) => {
    const inscription = inscriptions.find((item) => item.id === inscriptionId);
    const email = inscription?.guardian?.email;
    return {
      email: typeof email === 'string' && email.trim() ? email.trim() : 'No disponible',
      reason: 'El motivo del fallo no fue guardado por la versión anterior del sistema.',
      failedAt: '',
    };
  });

  return {
    id: campaign.id,
    type: campaign.type,
    status: campaign.status,
    total: campaign.recipientIds.length,
    sentCount: campaign.sentCount,
    failedCount: campaign.failedCount,
    nextIndex: campaign.nextIndex,
    skippedCount: campaign.skippedCount ?? 0,
    suppressedCount: campaign.suppressedCount ?? 0,
    failures,
    retryAfter: campaign.retryAfter,
  };
}

function recordCampaignFailure(campaign: EmailCampaign, inscriptionId: string, email: unknown, reason: string) {
  campaign.failedCount += 1;
  campaign.failedInscriptionIds.push(inscriptionId);
  campaign.failures ??= [];
  campaign.failures.push({
    email: typeof email === 'string' && email.trim() ? email.trim() : 'No registrado',
    reason: reason.replace(/\s+/g, ' ').trim().slice(0, 500),
    failedAt: new Date().toISOString(),
  });
}

function getMailFailureReason(error: unknown) {
  const message = error instanceof Error ? error.message : 'Error no identificado del servicio de correo.';
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : '';
  return [code, message].filter(Boolean).join(': ').replace(/\s+/g, ' ').trim().slice(0, 500);
}

function isGmailAuthRateLimit(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /Too many login attempts/i.test(message) && /454[\s-]*4\.7\.0/i.test(message);
}

function isPermanentRecipientRejection(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const mailError = error as { code?: unknown; responseCode?: unknown; command?: unknown };
  return typeof mailError.responseCode === 'number' &&
    mailError.responseCode >= 500 &&
    mailError.responseCode < 600 &&
    (mailError.code === 'EENVELOPE' || mailError.command === 'RCPT TO');
}

const EMAIL_CAMPAIGN_BATCH_SIZE = 5;
const EMAIL_CAMPAIGN_LOCK_MS = 2 * 60 * 1000;
const EMAIL_CAMPAIGN_AUTH_RETRY_DELAY_MS = 15 * 60 * 1000;

app.post('/api/admin/communications/suppressions', authenticateToken, requireStaff, asyncHandler(async (req: AuthRequest, res: Response) => {
  const db = getRequestDatabase(req);
  const emails = req.body?.emails;
  if (!Array.isArray(emails) || emails.length === 0 || emails.length > 500) {
    return res.status(400).json({ error: 'Pegue una lista de entre 1 y 500 correos.' });
  }
  if (emails.some((email: unknown) => typeof email !== 'string')) {
    return res.status(400).json({ error: 'La lista solo puede contener direcciones de correo.' });
  }

  const normalizedEmails = [...new Set(emails
    .map((email: string) => email.trim().toLowerCase())
    .filter(Boolean))];
  const invalidEmails = normalizedEmails.filter((email) => !isValidEmail(email));
  if (invalidEmails.length > 0) {
    return res.status(400).json({
      error: `Corrija los correos con formato inválido: ${invalidEmails.slice(0, 10).join(', ')}.`,
    });
  }
  if (normalizedEmails.length === 0) {
    return res.status(400).json({ error: 'Ingrese al menos un correo válido.' });
  }

  const added = normalizedEmails.filter((email) => !findEmailSuppression(db, email));
  for (const email of added) {
    suppressEmail(db, email, 'Agregado manualmente por reporte Mail Delivery Subsystem.', 'manual');
  }
  if (added.length > 0) {
    logAudit(
      db,
      { name: req.user!.name, id: req.user!.id },
      'BLOQUEO_CORREOS_REBOTADOS',
      'USUARIO',
      req.user!.id,
      `Se agregaron ${added.length} direcciones a la lista de supresión.`
    );
    await saveDatabase(db);
  }

  return res.json({
    addedCount: added.length,
    suppressions: db.emailSuppressions,
    message: added.length
      ? `Se bloquearon ${added.length} correos. No recibirán campañas ni códigos de edición.`
      : 'Todos los correos de la lista ya estaban bloqueados.',
  });
}));

app.delete('/api/admin/communications/suppressions/:email', authenticateToken, requireStaff, asyncHandler(async (req: AuthRequest, res: Response) => {
  const db = getRequestDatabase(req);
  const email = req.params.email.trim().toLowerCase();
  const index = db.emailSuppressions.findIndex((entry) => entry.email.trim().toLowerCase() === email);
  if (index === -1) {
    return res.status(404).json({ error: 'No se encontró ese correo en la lista de supresión.' });
  }
  db.emailSuppressions.splice(index, 1);
  logAudit(
    db,
    { name: req.user!.name, id: req.user!.id },
    'DESBLOQUEO_CORREO',
    'USUARIO',
    req.user!.id,
    `Se retiró ${email} de la lista de supresión.`
  );
  await saveDatabase(db);
  return res.json({ suppressions: db.emailSuppressions, message: 'El correo fue retirado de la lista de supresión.' });
}));

app.get('/api/admin/communications/summary', authenticateToken, requireStaff, (req: AuthRequest, res: Response) => {
  const db = getRequestDatabase(req);
  const eligibleInscriptions = db.inscriptions.filter((inscription: any) =>
    inscription.status === 'CONTINUA' && isValidEmail(inscription.guardian?.email)
  );
  const suppressedRecipients = eligibleInscriptions.filter((inscription: any) =>
    findEmailSuppression(db, inscription.guardian.email)
  ).length;
  const activeCampaign = [...db.emailCampaigns].reverse().find((campaign) => campaign.status === 'RUNNING');
  const latestCampaign = db.emailCampaigns.at(-1);
  const mailSettings = getSmtpSettings();

  res.setHeader('Cache-Control', 'no-store');
  return res.json({
    eligibleRecipients: eligibleInscriptions.length - suppressedRecipients,
    suppressedRecipients,
    suppressions: db.emailSuppressions,
    mailProvider: mailSettings?.provider || null,
    activeCampaign: activeCampaign ? getCampaignSummary(activeCampaign, db.inscriptions) : null,
    latestCampaign: latestCampaign ? getCampaignSummary(latestCampaign, db.inscriptions) : null,
  });
});

app.post('/api/admin/communications/test', authenticateToken, requireStaff, asyncHandler(async (req: AuthRequest, res: Response) => {
  const db = getRequestDatabase(req);
  const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
  const type = req.body?.type;

  if (!isValidEmail(email) || (type !== 'notice' && type !== 'receipt')) {
    return res.status(400).json({ error: 'Ingrese un correo válido y seleccione el tipo de prueba.' });
  }
  if (findEmailSuppression(db, email)) {
    return res.status(409).json({ error: 'Ese correo está bloqueado por un reporte de entrega fallida y no puede recibir mensajes de prueba.' });
  }

  const settings = getSmtpSettings();
  if (!settings) {
    return res.status(503).json({ error: 'El envío de correo no está configurado en el servidor.' });
  }

  const content = getCommunicationContent(type, true);
  const attachments = type === 'receipt'
    ? [{
        filename: 'Comprobante_Transporte_2027_PRUEBA.pdf',
        content: Buffer.from(generateInscriptionPDF(createTestInscription(), false)),
        contentType: 'application/pdf',
      }]
    : [];

  try {
    await createMailTransporter(settings).sendMail({
      from: settings.from,
      to: email,
      subject: content.subject,
      text: content.text,
      html: content.html,
      attachments,
    });
  } catch (error) {
    console.error('Falló el correo administrativo de prueba:', error instanceof Error ? error.message : 'Error desconocido');
    return res.status(502).json({ error: 'No se pudo enviar el correo de prueba. Verifique la configuración de Gmail/SMTP.' });
  }

  logAudit(
    db,
    { name: req.user!.name, id: req.user!.id },
    'ENVIO_CORREO_PRUEBA',
    'USUARIO',
    req.user!.id,
    `Correo de prueba enviado (${type === 'receipt' ? 'con PDF ficticio' : 'aviso'}).`
  );
  await saveDatabase(db);
  return res.json({ success: true, message: 'El correo de prueba fue enviado.' });
}));

app.post('/api/admin/communications/campaigns', authenticateToken, requireStaff, asyncHandler(async (req: AuthRequest, res: Response) => {
  const db = getRequestDatabase(req);
  const type = req.body?.type;
  if (type !== 'notice' && type !== 'receipt') {
    return res.status(400).json({ error: 'Seleccione una campaña de aviso o de comprobantes PDF.' });
  }

  if (!getSmtpSettings()) {
    return res.status(503).json({ error: 'El envío de correo no está configurado en el servidor.' });
  }

  if (db.emailCampaigns.some((campaign) => campaign.status === 'RUNNING')) {
    return res.status(409).json({ error: 'Ya hay una campaña en curso. Reanúdela antes de iniciar otra.' });
  }

  const eligibleInscriptions = db.inscriptions.filter((inscription: any) =>
    inscription.status === 'CONTINUA' && isValidEmail(inscription.guardian?.email)
  );
  const unsuppressedInscriptions = eligibleInscriptions.filter((inscription: any) =>
    !findEmailSuppression(db, inscription.guardian.email)
  );
  const sentKeys = new Set(db.emailCampaignDeliveries.map((delivery) =>
    getEmailDeliveryKey(delivery.type, delivery.inscriptionId, delivery.email)
  ));
  const recipientIds = unsuppressedInscriptions
    .filter((inscription: any) =>
      !sentKeys.has(getEmailDeliveryKey(type, inscription.id, inscription.guardian.email))
    )
    .map((inscription: any) => inscription.id);
  const skippedCount = unsuppressedInscriptions.length - recipientIds.length;
  const suppressedCount = eligibleInscriptions.length - unsuppressedInscriptions.length;

  if (eligibleInscriptions.length === 0) {
    return res.status(400).json({ error: 'No hay inscripciones de continuidad con un correo válido de acudiente.' });
  }
  if (recipientIds.length === 0) {
    return res.status(409).json({
      error: suppressedCount > 0
        ? 'No hay destinatarios nuevos: las direcciones restantes están bloqueadas o ya recibieron esta comunicación.'
        : 'Todos los destinatarios elegibles ya recibieron esta comunicación para esta inscripción. No se enviaron correos.',
    });
  }

  const campaign: EmailCampaign = {
    id: randomUUID(),
    type,
    createdAt: new Date().toISOString(),
    createdBy: req.user!.id,
    recipientIds,
    nextIndex: 0,
    sentCount: 0,
    failedCount: 0,
    failedInscriptionIds: [],
    skippedCount,
    suppressedCount,
    status: 'RUNNING',
  };
  db.emailCampaigns.push(campaign);
  db.emailCampaigns = db.emailCampaigns.slice(-30);
  logAudit(
    db,
    { name: req.user!.name, id: req.user!.id },
    'INICIO_ENVIO_MASIVO_CORREOS',
    'USUARIO',
    campaign.id,
    `Campaña ${type} iniciada para ${recipientIds.length} acudientes; ${skippedCount} ya atendidos y ${suppressedCount} bloqueados por entrega fallida.`
  );
  await saveDatabase(db);

  return res.status(201).json({ campaign: getCampaignSummary(campaign, db.inscriptions) });
}));

app.post('/api/admin/communications/campaigns/:id/process', authenticateToken, requireStaff, asyncHandler(async (req: AuthRequest, res: Response) => {
  const db = getRequestDatabase(req);
  const campaign = db.emailCampaigns.find((item) => item.id === req.params.id);
  if (!campaign) {
    return res.status(404).json({ error: 'No se encontró la campaña de correo.' });
  }
  if (campaign.status === 'COMPLETED') {
    return res.json({ campaign: getCampaignSummary(campaign, db.inscriptions), completed: true });
  }

  if (campaign.retryAfter && campaign.retryAfter > Date.now()) {
    const retryTime = new Date(campaign.retryAfter).toLocaleTimeString('es-CO', {
      hour: '2-digit',
      minute: '2-digit',
    });
    return res.status(429).json({
      error: `Gmail limitó temporalmente los inicios de sesión. La campaña está pausada; puede reanudarla después de las ${retryTime}.`,
    });
  }
  delete campaign.retryAfter;

  const settings = getSmtpSettings();
  if (!settings) {
    return res.status(503).json({ error: 'El envío de correo no está configurado en el servidor.' });
  }

  const now = Date.now();
  if (campaign.lockUntil && campaign.lockUntil > now) {
    return res.status(409).json({ error: 'La campaña ya se está procesando. Espere y vuelva a consultar el avance.' });
  }
  if (campaign.processing) {
    const interruptedInscription = db.inscriptions.find((item: any) => item.id === campaign.processing!.inscriptionId);
    const interruptedEmail = campaign.processing.email || interruptedInscription?.guardian?.email;
    if (typeof interruptedEmail === 'string' && interruptedEmail.trim()) {
      const deliveryKey = getEmailDeliveryKey(campaign.type, campaign.processing.inscriptionId, interruptedEmail);
      const hasPreviousDelivery = db.emailCampaignDeliveries.some((delivery) =>
        getEmailDeliveryKey(delivery.type, delivery.inscriptionId, delivery.email) === deliveryKey
      );
      if (!hasPreviousDelivery) {
        db.emailCampaignDeliveries.push({
          campaignId: campaign.id,
          type: campaign.type,
          inscriptionId: campaign.processing.inscriptionId,
          email: interruptedEmail.trim(),
          status: 'uncertain',
          sentAt: new Date().toISOString(),
        });
      }
    }
    recordCampaignFailure(
      campaign,
      campaign.processing.inscriptionId,
      interruptedEmail,
      'Entrega incierta: el proceso se interrumpió y no se pudo confirmar si el servicio aceptó el correo. Se omitirá en nuevos envíos para evitar duplicados; verifique manualmente antes de reenviarlo.'
    );
    campaign.nextIndex = Math.max(campaign.nextIndex, campaign.processing.index + 1);
    delete campaign.processing;
  }

  campaign.lockUntil = Date.now() + EMAIL_CAMPAIGN_LOCK_MS;
  await saveDatabase(db);
  const transporter = createMailTransporter(settings);

  for (let count = 0; count < EMAIL_CAMPAIGN_BATCH_SIZE && campaign.nextIndex < campaign.recipientIds.length; count += 1) {
    const index = campaign.nextIndex;
    const inscriptionId = campaign.recipientIds[index];
    const inscription = db.inscriptions.find((item: any) => item.id === inscriptionId);
    if (!inscription || inscription.status !== 'CONTINUA' || !isValidEmail(inscription.guardian?.email)) {
      const reason = !inscription
        ? 'No se encontró la inscripción en la base de datos.'
        : inscription.status !== 'CONTINUA'
          ? 'La inscripción ya no está en estado de continuidad.'
          : 'El correo del acudiente está vacío o no tiene un formato válido.';
      recordCampaignFailure(campaign, inscriptionId, inscription?.guardian?.email, reason);
      campaign.nextIndex += 1;
      await saveDatabase(db);
      continue;
    }

    if (findEmailSuppression(db, inscription.guardian.email)) {
      campaign.suppressedCount = (campaign.suppressedCount ?? 0) + 1;
      campaign.nextIndex += 1;
      await saveDatabase(db);
      continue;
    }

    campaign.processing = { index, inscriptionId, email: inscription.guardian.email.trim() };
    campaign.lockUntil = Date.now() + EMAIL_CAMPAIGN_LOCK_MS;
    await saveDatabase(db);

    try {
      const content = getCommunicationContent(campaign.type);
      const attachments = campaign.type === 'receipt'
        ? [{
            filename: `Comprobante_Transporte_2027_${String(inscription.student?.documentNumber || inscription.id).replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`,
            content: Buffer.from(generateInscriptionPDF(inscription, false)),
            contentType: 'application/pdf',
          }]
        : [];
      await transporter.sendMail({
        from: settings.from,
        to: inscription.guardian.email,
        subject: content.subject,
        text: content.text,
        html: content.html,
        attachments,
      });
      campaign.sentCount += 1;
      db.emailCampaignDeliveries.push({
        campaignId: campaign.id,
        type: campaign.type,
        inscriptionId,
        email: inscription.guardian.email.trim(),
        status: 'sent',
        sentAt: new Date().toISOString(),
      });
    } catch (error) {
      if (isGmailAuthRateLimit(error)) {
        campaign.retryAfter = Date.now() + EMAIL_CAMPAIGN_AUTH_RETRY_DELAY_MS;
        delete campaign.processing;
        delete campaign.lockUntil;
        await saveDatabase(db);
        const retryTime = new Date(campaign.retryAfter).toLocaleTimeString('es-CO', {
          hour: '2-digit',
          minute: '2-digit',
        });
        return res.status(429).json({
          error: `Gmail limitó temporalmente los inicios de sesión. La campaña se pausó sin marcar este correo como fallido; reanúdela después de las ${retryTime}.`,
        });
      }

      const reason = getMailFailureReason(error);
      recordCampaignFailure(campaign, inscriptionId, inscription.guardian?.email, reason);
      if (isPermanentRecipientRejection(error)) {
        suppressEmail(
          db,
          inscription.guardian.email,
          `Rechazo permanente del servidor de correo: ${reason}`,
          'automatic'
        );
        campaign.suppressedCount = (campaign.suppressedCount ?? 0) + 1;
      }
      console.error('Falló un correo de la campaña:', {
        campaignId: campaign.id,
        inscriptionId,
        error: reason,
      });
    }

    campaign.nextIndex = index + 1;
    delete campaign.processing;
    await saveDatabase(db);
  }

  if (campaign.nextIndex >= campaign.recipientIds.length) {
    campaign.status = 'COMPLETED';
    campaign.completedAt = new Date().toISOString();
    delete campaign.lockUntil;
    logAudit(
      db,
      { name: req.user!.name, id: req.user!.id },
      'FIN_ENVIO_MASIVO_CORREOS',
      'USUARIO',
      campaign.id,
      `Campaña ${campaign.type} finalizada: ${campaign.sentCount} enviados, ${campaign.failedCount} fallidos.`
    );
  } else {
    delete campaign.lockUntil;
  }

  await saveDatabase(db);
  return res.json({
    campaign: getCampaignSummary(campaign, db.inscriptions),
    completed: campaign.status === 'COMPLETED',
  });
}));

app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'Ruta API no encontrada.' });
});

app.use('/api', (err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('API request failed:', err);
  if (_req.originalUrl.split('?')[0].endsWith('/api/health')) {
    return res.status(503).json({
      ok: false,
      database: {
        connected: false,
        provider: MONGODB_URI ? 'MongoDB' : 'JSON local'
      },
      error: MONGODB_URI
        ? 'No fue posible conectar con MongoDB. Revisa MONGODB_URI, MONGODB_DB y el acceso de red en Atlas.'
        : 'MONGODB_URI no está configurada en el servidor.'
    });
  }
  res.status(500).json({ error: 'Error del servidor al consultar o guardar la información.' });
});

if (process.env.VERCEL) {
  const distPath = path.join(PROJECT_ROOT, 'dist');
  app.use(express.static(distPath));
  app.get('*', (req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

// Vite Middleware for Dev vs Production Static
async function startServer() {
  await loadDatabase();
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(PROJECT_ROOT, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Nobsa Transporte 2027] Servidor ejecutándose en http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer().catch((err) => {
    console.error('Error starting server:', err);
    process.exitCode = 1;
  });
}

export { app };
export default app;
