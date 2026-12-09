import {
  Provincia,
  Departamento,
  Localidad,
  GeorefProvinciasResponse,
  GeorefDepartamentosResponse,
  GeorefLocalidadesResponse,
  GeorefSnapshot,
} from "../interfaces/georef.interface";
import { AppError } from "../errors/app-error";
import { sanitizeForLog } from "../utils/log.util";
// Respaldo local (datasets estáticos oficiales). Al importarse, tsc lo copia a dist/data.
import snapshotData from "../data/georef-snapshot.json";

const GEOREF_BASE_URL =
  process.env.GEOREF_API_URL ?? "https://apis.datos.gob.ar/georef/api";

// Falla rápido si la env apunta a un esquema no http(s) (mitiga SSRF por configuración comprometida)
const baseUrlProtocol = new URL(GEOREF_BASE_URL).protocol;
if (baseUrlProtocol !== "https:" && baseUrlProtocol !== "http:") {
  throw new Error("GEOREF_API_URL debe ser una URL http(s) válida");
}

const parsePositiveInt = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const REQUEST_TIMEOUT_MS = parsePositiveInt(
  process.env.GEOREF_TIMEOUT_MS,
  5_000,
);
// Tras una falla de la API se responde desde el respaldo sin reintentarla durante este lapso,
// para no sumar el timeout a cada request mientras dure la caída.
const RETRY_COOLDOWN_MS = parsePositiveInt(
  process.env.GEOREF_RETRY_COOLDOWN_MS,
  30_000,
);
// Los datos geográficos casi no cambian: cache en memoria por 24 horas
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
// Tope de entradas para evitar crecimiento sin límite del cache en memoria
const MAX_CACHE_ENTRIES = 500;

const snapshot = snapshotData as GeorefSnapshot;

interface CacheEntry {
  data: unknown;
  expiresAt: number;
}

// Las entradas vencidas no se borran al leerlas: sirven de respaldo (stale) si la API cae.
const cache = new Map<string, CacheEntry>();

const getFromCache = <T>(key: string, allowStale = false): T | null => {
  const entry = cache.get(key);
  if (!entry) return null;
  if (!allowStale && Date.now() > entry.expiresAt) return null;
  return entry.data as T;
};

const setInCache = (key: string, data: unknown): void => {
  // Reinsertar mueve la clave al final: el desalojo es de la entrada menos actualizada
  cache.delete(key);
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
};

// Consulta la API Georef con timeout y manejo de errores de red
const fetchGeoref = async <T>(
  path: string,
  params: Record<string, string>,
): Promise<T> => {
  const url = `${GEOREF_BASE_URL}${path}?${new URLSearchParams(params)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, { signal: controller.signal });

    if (!response.ok) {
      throw new AppError(
        `La API Georef respondió con un error (status ${response.status})`,
        502,
      );
    }

    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error instanceof Error && error.name === "AbortError") {
      throw new AppError(
        "Tiempo de espera agotado al consultar la API Georef",
        504,
      );
    }
    throw new AppError("No se pudo conectar con la API Georef", 502);
  } finally {
    clearTimeout(timeout);
  }
};

const sortByNombre = <T extends { nombre: string }>(items: T[]): T[] =>
  [...items].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));

// Valida que la respuesta traiga la lista esperada (una respuesta malformada cuenta como falla)
const requireList = <T>(list: T[] | undefined): T[] => {
  if (!Array.isArray(list)) {
    throw new AppError("La API Georef devolvió una respuesta inválida", 502);
  }
  return list;
};

// ---- Respaldo: snapshot local. Devuelve null si no puede responder la consulta. ----

const toRef = ({ id, nombre }: { id: string; nombre: string }) => ({
  id,
  nombre,
});

const existeProvincia = (provinciaId: string): boolean =>
  snapshot.provincias.some((p) => p.id === provinciaId);

const existeDepartamento = (provinciaId: string, departamentoId: string) =>
  snapshot.departamentos.some(
    (d) => d.id === departamentoId && d.provinciaId === provinciaId,
  );

const snapshotProvincias = (): Provincia[] => snapshot.provincias.map(toRef);

const snapshotDepartamentos = (provinciaId: string): Departamento[] | null => {
  if (!existeProvincia(provinciaId)) return null;
  return snapshot.departamentos
    .filter((d) => d.provinciaId === provinciaId)
    .map(toRef);
};

const snapshotLocalidades = (
  provinciaId: string,
  departamentoId?: string,
): Localidad[] | null => {
  if (!existeProvincia(provinciaId)) return null;
  if (departamentoId && !existeDepartamento(provinciaId, departamentoId)) {
    return null;
  }
  return snapshot.localidades
    .filter(
      (l) =>
        l.provinciaId === provinciaId &&
        (!departamentoId || l.departamentoId === departamentoId),
    )
    .map(toRef);
};

// ---- Orquestación: API en vivo → cache vencido → snapshot ----

let liveRetryAt = 0;
let lastLiveError: AppError | null = null;

const toAppError = (error: unknown): AppError =>
  error instanceof AppError
    ? error
    : new AppError("No se pudo conectar con la API Georef", 502);

const warnFallback = (cacheKey: string, error: AppError, source: string) => {
  console.warn(
    `[georef] API no disponible (${sanitizeForLog(error.message)}): se sirve ${source} ` +
      `para "${sanitizeForLog(cacheKey)}"; próximo reintento en ${RETRY_COOLDOWN_MS / 1000}s.`,
  );
};

// Se loguea una sola advertencia por falla de la API; durante el cooldown se sirve en silencio.
const serveFallback = <T extends { nombre: string }>(
  cacheKey: string,
  fromSnapshot: () => T[] | null,
  error: AppError,
  logWarning: boolean,
): T[] => {
  const stale = getFromCache<T[]>(cacheKey, true);
  if (stale) {
    if (logWarning) warnFallback(cacheKey, error, "cache vencido");
    return stale;
  }

  // El resultado del snapshot no se cachea: al vencer el cooldown se vuelve a probar la API.
  const fromSnapshotData = fromSnapshot();
  if (!fromSnapshotData) throw error;
  if (logWarning) warnFallback(cacheKey, error, "snapshot local");
  return sortByNombre(fromSnapshotData);
};

const resolveGeoref = async <T extends { nombre: string }>(
  cacheKey: string,
  fetchLive: () => Promise<T[]>,
  fromSnapshot: () => T[] | null,
): Promise<T[]> => {
  const fresh = getFromCache<T[]>(cacheKey);
  if (fresh) return fresh;

  // API marcada como caída hace poco: se responde desde el respaldo sin esperar otro timeout
  if (lastLiveError && Date.now() < liveRetryAt) {
    return serveFallback(cacheKey, fromSnapshot, lastLiveError, false);
  }

  try {
    const data = sortByNombre(await fetchLive());
    lastLiveError = null;
    setInCache(cacheKey, data);
    return data;
  } catch (error) {
    lastLiveError = toAppError(error);
    liveRetryAt = Date.now() + RETRY_COOLDOWN_MS;
    return serveFallback(cacheKey, fromSnapshot, lastLiveError, true);
  }
};

export const georefService = {
  getProvincias(): Promise<Provincia[]> {
    return resolveGeoref(
      "provincias",
      async () => {
        const response = await fetchGeoref<GeorefProvinciasResponse>(
          "/provincias",
          { campos: "id,nombre", max: "100" },
        );
        return requireList(response.provincias);
      },
      snapshotProvincias,
    );
  },

  getDepartamentos(provinciaId: string): Promise<Departamento[]> {
    return resolveGeoref(
      `departamentos:${provinciaId}`,
      async () => {
        const response = await fetchGeoref<GeorefDepartamentosResponse>(
          "/departamentos",
          { provincia: provinciaId, campos: "id,nombre", max: "500" },
        );
        return requireList(response.departamentos);
      },
      () => snapshotDepartamentos(provinciaId),
    );
  },

  getLocalidades(
    provinciaId: string,
    departamentoId?: string,
  ): Promise<Localidad[]> {
    const params: Record<string, string> = {
      provincia: provinciaId,
      campos: "id,nombre",
      max: "1000",
    };
    if (departamentoId) {
      params.departamento = departamentoId;
    }

    return resolveGeoref(
      `localidades:${provinciaId}:${departamentoId ?? "todas"}`,
      async () => {
        const response = await fetchGeoref<GeorefLocalidadesResponse>(
          "/localidades",
          params,
        );
        return requireList(response.localidades);
      },
      () => snapshotLocalidades(provinciaId, departamentoId),
    );
  },
};
