import type { AppError } from "../src/errors/app-error";
import type { georefService as GeorefServiceType } from "../src/services/georef.service";

type GeorefService = typeof GeorefServiceType;

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

// Cada test carga una instancia nueva del módulo (cache y cooldown en memoria limpios).
// AppError se carga en el mismo registro aislado para que instanceof funcione.
const loadModules = (): {
  service: GeorefService;
  AppErrorClass: typeof AppError;
} => {
  let loaded: { service: GeorefService; AppErrorClass: typeof AppError } | undefined;
  jest.isolateModules(() => {
    loaded = {
      service: (
        jest.requireActual("../src/services/georef.service") as {
          georefService: GeorefService;
        }
      ).georefService,
      AppErrorClass: (
        jest.requireActual("../src/errors/app-error") as {
          AppError: typeof AppError;
        }
      ).AppError,
    };
  });
  if (!loaded) throw new Error("No se pudo cargar georef.service");
  return loaded;
};

const loadService = (): GeorefService => loadModules().service;

const HOUR_MS = 60 * 60 * 1000;

describe("georefService — resiliencia ante caídas de la API", () => {
  let fetchMock: jest.SpiedFunction<typeof fetch>;
  let warnMock: jest.SpiedFunction<typeof console.warn>;
  let now: number;

  beforeEach(() => {
    now = Date.parse("2026-12-09T12:00:00Z");
    jest.spyOn(Date, "now").mockImplementation(() => now);
    fetchMock = jest.spyOn(globalThis, "fetch");
    warnMock = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("API en vivo OK: devuelve los datos ordenados por nombre y los cachea", async () => {
    const service = loadService();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        cantidad: 2,
        total: 2,
        inicio: 0,
        provincias: [
          { id: "30", nombre: "Entre Ríos" },
          { id: "14", nombre: "Córdoba" },
        ],
      }),
    );

    const primera = await service.getProvincias();
    const segunda = await service.getProvincias();

    expect(primera).toEqual([
      { id: "14", nombre: "Córdoba" },
      { id: "30", nombre: "Entre Ríos" },
    ]);
    expect(segunda).toEqual(primera);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/provincias?");
    expect(warnMock).not.toHaveBeenCalled();
  });

  it("API caída con cache vencido: sirve el dato stale y loguea una sola advertencia", async () => {
    const service = loadService();
    const departamentos = [
      { id: "30008", nombre: "Colón" },
      { id: "30015", nombre: "Concordia" },
    ];
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ cantidad: 2, total: 2, inicio: 0, departamentos }),
    );
    await service.getDepartamentos("30");

    now += 25 * HOUR_MS; // el cache de 24h venció
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 521));

    await expect(service.getDepartamentos("30")).resolves.toEqual(
      departamentos,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(warnMock).toHaveBeenCalledTimes(1);
    expect(String(warnMock.mock.calls[0][0])).toContain("cache vencido");
  });

  it("API caída sin cache: responde desde el snapshot filtrado por provincia y departamento", async () => {
    const service = loadService();
    fetchMock.mockResolvedValue(jsonResponse({}, 521));

    const localidades = await service.getLocalidades("30", "30008");

    expect(localidades.length).toBeGreaterThan(0);
    expect(localidades).toContainEqual({ id: "30008050", nombre: "Hocker" });
    localidades.forEach((l) => {
      expect(Object.keys(l).sort()).toEqual(["id", "nombre"]);
      expect(l.id).toMatch(/^30008\d{3}$/);
    });
    const nombres = localidades.map((l) => l.nombre);
    expect(nombres).toEqual(
      [...nombres].sort((a, b) => a.localeCompare(b, "es")),
    );
    expect(warnMock).toHaveBeenCalledTimes(1);
    expect(String(warnMock.mock.calls[0][0])).toContain("snapshot local");
  });

  it("snapshot: provincias con acentos y departamentos solo de la provincia pedida", async () => {
    const service = loadService();
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));

    const provincias = await service.getProvincias();
    const departamentos = await service.getDepartamentos("30");
    const localidadesProvincia = await service.getLocalidades("30");

    expect(provincias).toHaveLength(24);
    expect(provincias).toContainEqual({ id: "30", nombre: "Entre Ríos" });
    expect(departamentos).toContainEqual({ id: "30008", nombre: "Colón" });
    departamentos.forEach((d) => expect(d.id.startsWith("30")).toBe(true));
    expect(localidadesProvincia.length).toBeGreaterThan(0);
    localidadesProvincia.forEach((l) => expect(l.id.startsWith("30")).toBe(true));
  });

  it("timeout de la API: cae al snapshot", async () => {
    const service = loadService();
    const abortError = new Error("aborted");
    abortError.name = "AbortError";
    fetchMock.mockRejectedValueOnce(abortError);

    const departamentos = await service.getDepartamentos("14");

    expect(departamentos.length).toBeGreaterThan(0);
    expect(String(warnMock.mock.calls[0][0])).toContain(
      "Tiempo de espera agotado",
    );
  });

  it("ni cache ni snapshot pueden responder: propaga el AppError original", async () => {
    const { service, AppErrorClass } = loadModules();
    fetchMock.mockResolvedValue(jsonResponse({}, 521));

    const provinciaInexistente = service.getDepartamentos("99");
    await expect(provinciaInexistente).rejects.toBeInstanceOf(AppErrorClass);
    await expect(provinciaInexistente).rejects.toMatchObject({
      statusCode: 502,
      message: "La API Georef respondió con un error (status 521)",
    });

    // Departamento que no pertenece a la provincia pedida
    await expect(service.getLocalidades("30", "06007")).rejects.toMatchObject({
      statusCode: 502,
    });
  });

  it("tras una falla no reintenta la API durante el cooldown y luego vuelve a la API en vivo", async () => {
    const service = loadService();
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 521));
    await service.getDepartamentos("30");

    // Dentro del cooldown: respaldo directo, sin fetch ni nuevas advertencias
    await service.getDepartamentos("30");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(warnMock).toHaveBeenCalledTimes(1);

    now += 60_000;
    const vivos = [{ id: "30008", nombre: "Colón (API)" }];
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ cantidad: 1, total: 1, inicio: 0, departamentos: vivos }),
    );

    // El resultado del snapshot no quedó cacheado como fresco: se consulta la API recuperada
    await expect(service.getDepartamentos("30")).resolves.toEqual(vivos);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("respuesta malformada de la API: se trata como falla y usa el respaldo", async () => {
    const service = loadService();
    fetchMock.mockResolvedValueOnce(jsonResponse({ inesperado: true }));

    const provincias = await service.getProvincias();

    expect(provincias).toHaveLength(24);
    expect(warnMock).toHaveBeenCalledTimes(1);
  });
});
