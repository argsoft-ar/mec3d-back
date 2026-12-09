/**
 * Genera el snapshot local de Georef (src/data/georef-snapshot.json) a partir de los
 * datasets estáticos oficiales. Es el respaldo que usa georef.service cuando la API en vivo
 * no responde. Uso: `npm run georef:snapshot` (requiere salida a internet).
 */
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  GeorefSnapshot,
  SnapshotDepartamento,
  SnapshotLocalidad,
} from "../interfaces/georef.interface";

const DATASET_BASE_URL =
  process.env.GEOREF_DATASET_URL ?? "https://infra.datos.gob.ar/georef";
const OUTPUT_PATH = path.resolve(__dirname, "../data/georef-snapshot.json");
const REQUEST_TIMEOUT_MS = 60_000;

const refSchema = z.object({ id: z.string().min(1), nombre: z.string().min(1) });

const provinciasSchema = z.object({ provincias: z.array(refSchema).min(1) });

const departamentosSchema = z.object({
  departamentos: z
    .array(refSchema.extend({ provincia: z.object({ id: z.string() }) }))
    .min(1),
});

const localidadSchema = refSchema.extend({
  provincia: z.object({ id: z.string() }),
  departamento: z.object({ id: z.string().nullable() }).nullable(),
  localidad_censal: refSchema.nullish(),
});

const localidadesSchema = z.object({
  localidades: z.array(localidadSchema).min(1),
});

type LocalidadDataset = z.infer<typeof localidadSchema>;

const LOCALIDAD_CENSAL_REGEX = /^\d{8}$/;

/**
 * El dataset mezcla localidades censales (8 dígitos) con "Entidades" (10 dígitos =
 * censal + 2), un esquema que no es el BAHRA de 11 de la API y que el resto del sistema no
 * interpreta. Se conservan solo localidades censales: las entidades se colapsan en su
 * localidad censal cuando esta no figura por sí misma (p. ej. las comunas de CABA).
 */
const aLocalidadesCensales = (
  dataset: LocalidadDataset[],
): SnapshotLocalidad[] => {
  const censales = new Map<string, SnapshotLocalidad>();
  const aSnapshot = (l: LocalidadDataset, id: string, nombre: string) => ({
    id,
    nombre,
    provinciaId: l.provincia.id,
    departamentoId: l.departamento?.id ?? null,
  });

  dataset
    .filter((l) => LOCALIDAD_CENSAL_REGEX.test(l.id))
    .forEach((l) => censales.set(l.id, aSnapshot(l, l.id, l.nombre)));

  dataset
    .filter((l) => !LOCALIDAD_CENSAL_REGEX.test(l.id))
    .forEach((l) => {
      const censal = l.localidad_censal;
      if (!censal || !LOCALIDAD_CENSAL_REGEX.test(censal.id)) {
        throw new Error(`Localidad ${l.id} sin localidad censal válida`);
      }
      if (!censales.has(censal.id)) {
        censales.set(censal.id, aSnapshot(l, censal.id, censal.nombre));
      }
    });

  return [...censales.values()];
};

const descargar = async (nombre: string): Promise<unknown> => {
  const url = `${DATASET_BASE_URL}/${nombre}.json`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`No se pudo descargar ${url} (status ${response.status})`);
  }
  return response.json();
};

const porId = <T extends { id: string }>(a: T, b: T): number =>
  a.id.localeCompare(b.id);

// Un objeto por línea: el archivo queda compacto y los diffs al regenerarlo son legibles.
const serializar = (snapshot: GeorefSnapshot): string => {
  const linea = (item: object): string => `    ${JSON.stringify(item)}`;
  const lista = (items: object[]): string => {
    const cuerpo = items.map(linea).join(",\n");
    return `[\n${cuerpo}\n  ]`;
  };
  return [
    "{",
    `  "generatedAt": ${JSON.stringify(snapshot.generatedAt)},`,
    `  "source": ${JSON.stringify(snapshot.source)},`,
    `  "provincias": ${lista(snapshot.provincias)},`,
    `  "departamentos": ${lista(snapshot.departamentos)},`,
    `  "localidades": ${lista(snapshot.localidades)}`,
    "}",
    "",
  ].join("\n");
};

async function generarSnapshot(): Promise<void> {
  const [provRaw, deptRaw, locRaw] = await Promise.all([
    descargar("provincias"),
    descargar("departamentos"),
    descargar("localidades"),
  ]);

  const provincias = provinciasSchema
    .parse(provRaw)
    .provincias.map(({ id, nombre }) => ({ id, nombre }))
    .sort(porId);

  const departamentos: SnapshotDepartamento[] = departamentosSchema
    .parse(deptRaw)
    .departamentos.map((d) => ({
      id: d.id,
      nombre: d.nombre,
      provinciaId: d.provincia.id,
    }))
    .sort(porId);

  const localidades = aLocalidadesCensales(
    localidadesSchema.parse(locRaw).localidades,
  ).sort(porId);

  const snapshot: GeorefSnapshot = {
    generatedAt: new Date().toISOString(),
    source: DATASET_BASE_URL,
    provincias,
    departamentos,
    localidades,
  };

  await mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await writeFile(OUTPUT_PATH, serializar(snapshot), { encoding: "utf8" });

  console.log(
    `Snapshot Georef escrito en ${OUTPUT_PATH}: ${provincias.length} provincias, ` +
      `${departamentos.length} departamentos, ${localidades.length} localidades.`,
  );
}

generarSnapshot().catch((error: unknown) => {
  console.error("Error generando el snapshot de Georef:", error);
  process.exit(1);
});
