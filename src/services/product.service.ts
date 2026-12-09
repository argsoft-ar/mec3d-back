import { disenoRepository } from "../repositories/diseno.repository";
import { compraRepository } from "../repositories/compra.repository";
import { ordenFabricacionRepository } from "../repositories/orden-fabricacion.repository";
import { uploadRepository } from "../repositories/upload.repository";
import { claveUploadDesdeUrl } from "../utils/upload-key.util";
import { Db, withTransaction } from "../utils/transaction.util";
import type { UploadTipo } from "../interfaces/upload.interface";
import {
  Product,
  ProductDesigner,
  CreateProductDTO,
  UpdateProductDTO,
  PartialUpdateProductDTO,
  ProductListFilters,
  DesignerResumen,
  DesignerResumenRow,
} from "../interfaces/product.interface";
import {
  PaginationParams,
  PaginatedResponse,
} from "../interfaces/pagination.interface";
import {
  NotFoundError,
  ForbiddenError,
  ValidationError,
  ConflictError,
} from "../errors/app-error";
import {
  esCategoriaPlano,
  esFormatoPlano,
  MSG_FORMATO_PLANO,
  validarArchivoSegunCategoria,
} from "../utils/plano.util";
import { catalogoService } from "./catalogo.service";
import {
  archivoService,
  ArchivoFirmado,
  PreviewFirmado,
} from "./archivo.service";
import { previewService } from "./preview.service";

// Dispara la generación del preview 3D en segundo plano; los planos técnicos no tienen preview.
function programarPreview(
  disenoId: string,
  archivoUrl: string,
  esPlano: boolean,
  userId: string,
): void {
  if (!esPlano) void previewService.programar(disenoId, archivoUrl, userId);
}

// Best-effort: quita la key de la fila y borra el objeto; un fallo no rompe la operación del usuario.
async function descartarPreview(
  disenoId: string,
  previewKey: string | null | undefined,
): Promise<void> {
  if (!previewKey) return;
  try {
    await disenoRepository.clearPreviewUrl(disenoId, previewKey);
    await previewService.descartar(previewKey);
  } catch (error) {
    console.error(
      `❌ No se pudo descartar el preview del diseño ${disenoId}: ${error instanceof Error ? error.name : "Error"}`,
    );
  }
}

// Efectos sobre el preview tras escribir: un archivo nuevo invalida el anterior y regenera (solo
// acá, no por preview_url NULL: un fallo no se reintenta en cada PUT/PATCH; lo recupera el
// backfill); pasar a plano lo descarta. `previewKeyAnterior` es la clave leída dentro de la
// transacción de escritura (la que realmente quedó reemplazada).
function actualizarPreviewTrasEscritura(
  disenoId: string,
  previewKeyAnterior: string | null | undefined,
  archivoUrl: string,
  cambioArchivo: boolean,
  esPlano: boolean,
  userId: string,
): void {
  if (cambioArchivo || esPlano)
    void descartarPreview(disenoId, previewKeyAnterior);
  if (cambioArchivo) programarPreview(disenoId, archivoUrl, esPlano, userId);
}

// La extensión de archivoUrl debe ser coherente con la categoría canónica y, en planos, con `formato`.
function assertArchivoCoherente(
  archivoUrl: string,
  formato: string | null | undefined,
  esPlano: boolean,
): void {
  const mensaje = validarArchivoSegunCategoria(archivoUrl, formato, esPlano);
  if (mensaje) throw new ValidationError(mensaje);
}

// Un diseño con fabricación en curso no puede pasar a "Planos técnicos" (no admiten fabricación).
async function assertSinFabricacionEnCurso(
  disenoId: string,
  db: Db,
): Promise<void> {
  const enCurso =
    (await compraRepository.existeFabricacionEnCurso(disenoId, db)) ||
    (await ordenFabricacionRepository.existeActivaPorDiseno(disenoId, db));
  if (enCurso) {
    throw new ConflictError(
      'No se puede cambiar el diseño a la categoría "Planos técnicos" mientras tenga compras u órdenes de fabricación en curso',
    );
  }
}

// Al pasar a plano, el lock del diseño y el chequeo de fabricación viajan en la misma
// transacción que el UPDATE; compraService.crear toma el mismo lock para serializarse con él.
async function conChequeoCambioAPlano<T>(
  disenoId: string,
  cambiaAPlano: boolean,
  escribir: (db?: Db) => Promise<T>,
): Promise<T> {
  if (!cambiaAPlano) return escribir();
  return withTransaction(async (client) => {
    await disenoRepository.lockById(client, disenoId);
    await assertSinFabricacionEnCurso(disenoId, client);
    return escribir(client);
  });
}

// Valida contra el catálogo (DB) que la tecnología exista y que todos los materiales
// existan y pertenezcan a esa tecnología; devuelve los ids a persistir. Solo los planos
// técnicos pueden omitir tecnología y materiales.
async function resolverTecnologiaYMateriales(
  tecnologia: string | undefined,
  materiales: string[] | undefined,
  esPlano: boolean,
): Promise<{ tecnologiaId: number | null; materialIds: number[] }> {
  if (!tecnologia) {
    if (!esPlano) {
      throw new ValidationError("La tecnología es obligatoria");
    }
    if (materiales?.length) {
      throw new ValidationError(
        "Los materiales requieren indicar la tecnología",
      );
    }
    return { tecnologiaId: null, materialIds: [] };
  }
  if (!esPlano && !materiales?.length) {
    throw new ValidationError("Debe indicar al menos un material");
  }
  const tec = await catalogoService.resolverTecnologia(tecnologia);
  const mats = await catalogoService.resolverMateriales(
    materiales ?? [],
    tec.id,
  );
  return { tecnologiaId: tec.id, materialIds: mats.map((m) => m.id) };
}

// PATCH: resuelve la tecnología indicada (si la hay) y registra el cambio en `updates`.
// Devuelve la tecnología resultante del diseño.
async function resolverTecnologiaParcial(
  tecnologia: string | undefined,
  materialesIndicados: boolean,
  tecnologiaActual: number | null,
  updates: Record<string, unknown>,
): Promise<number | null> {
  let tecnologiaId: number | null = tecnologiaActual ?? null;
  if (tecnologia !== undefined) {
    const tec = await catalogoService.resolverTecnologia(tecnologia);
    if (tec.id !== tecnologiaActual) {
      // Los materiales actuales (si los hay) pertenecen a la tecnología anterior.
      if (!materialesIndicados && tecnologiaActual !== null) {
        throw new ValidationError(
          "Al cambiar la tecnología debe indicar también los materiales compatibles",
        );
      }
      updates.tecnologiaId = tec.id;
    }
    tecnologiaId = tec.id;
  }

  if (materialesIndicados && tecnologiaId === null) {
    throw new ValidationError(
      "Los materiales requieren indicar la tecnología",
    );
  }
  return tecnologiaId;
}

// Reglas por categoría sobre el estado resultante del diseño (PATCH).
async function validarReglasDeCategoria(estado: {
  disenoId: string;
  esPlano: boolean;
  formato: string | null | undefined;
  tecnologiaId: number | null;
  materialesIndicados: boolean;
  categoriaAnterior: string | null | undefined;
}): Promise<void> {
  if (estado.esPlano) {
    if (!esFormatoPlano(estado.formato)) {
      throw new ValidationError(MSG_FORMATO_PLANO);
    }
    return;
  }
  if (estado.tecnologiaId === null) {
    throw new ValidationError("La tecnología es obligatoria");
  }
  // Un plano (sin materiales) que pasa a otra categoría debe quedar con materiales.
  if (
    esCategoriaPlano(estado.categoriaAnterior) &&
    !estado.materialesIndicados &&
    (await catalogoService.getMaterialesDeDiseno(estado.disenoId)).length === 0
  ) {
    throw new ValidationError("Debe indicar al menos un material");
  }
}

// Ids de los materiales indicados en un PATCH; undefined si no se indicaron (no se tocan).
async function resolverMaterialIdsParcial(
  materiales: string[] | undefined,
  tecnologiaId: number | null,
): Promise<number[] | undefined> {
  if (materiales === undefined || tecnologiaId === null) return undefined;
  return (
    await catalogoService.resolverMateriales(materiales, tecnologiaId)
  ).map((m) => m.id);
}

// archivoUrl / imagenUrl deben pertenecer a una subida registrada del propio usuario (tabla
// uploads). Una URL que la plataforma no conoce (legacy, anterior al registro) solo se acepta
// fuera de producción; la de otro usuario se rechaza siempre.
export async function verificarUploadsPropios(
  userId: string,
  urls: { archivoUrl?: string | null; imagenUrl?: string | null },
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const chequeos: [string | null | undefined, UploadTipo, string][] = [
    [urls.archivoUrl, "modelo", "archivoUrl"],
    [urls.imagenUrl, "imagen", "imagenUrl"],
  ];
  for (const [url, tipo, campo] of chequeos) {
    if (!url) continue;
    const key = claveUploadDesdeUrl(url, tipo, env);
    const duenio = key
      ? await uploadRepository.getPropietario(key, tipo) // NOSONAR S9382: solo dos chequeos; el orden define qué error se informa primero (archivoUrl antes que imagenUrl) y evita consultas tras un rechazo
      : null;
    if (duenio === userId) continue;
    if (duenio !== null) {
      throw new ForbiddenError(
        `${campo} corresponde a un archivo subido por otro usuario`,
      );
    }
    if (env.NODE_ENV === "production") {
      throw new ValidationError(
        `${campo} debe ser un archivo subido a través de la plataforma`,
      );
    }
  }
}

/**
 * Mapea una fila de la BD (snake_case) a la interfaz Product (camelCase)
 */
function mapRowToProduct(row: any): Product {
  return {
    id: row.id,
    designerId: row.designer_id,
    title: row.titulo,
    description: row.descripcion || "",
    imageUrl: row.imagen_url || "https://via.placeholder.com/300",
    rating: Number.parseFloat(row.rating) || 0,
    reviewCount: Number.parseInt(row.review_count) || 0,
    downloads: Number.parseInt(row.descargas) || 0,
    price: Number.parseFloat(row.precio_base) || 0,
    pesoGramos: row.peso_gramos ?? null,
    format: row.formato || "STL",
    categoria: row.categoria_nombre || undefined,
    tecnologia: row.tecnologia_nombre ?? null,
    materiales: row.materiales_nombres ?? [],
    archivoUrl: row.archivo_url || undefined,
    specs: row.especificaciones || null,
    designer: mapDesigner(row),
  };
}

// Única derivación del diseñador público (Product.designer y resumen): mismo nombre/iniciales.
function mapDesigner(row: {
  designer_name?: string | null;
  designer_tagline?: string | null;
  designer_zona_id?: number | null;
}): ProductDesigner {
  const name = row.designer_name || "Anónimo";
  return {
    name,
    initials: name.substring(0, 2).toUpperCase(),
    tagline: row.designer_tagline || "Diseñador 3D",
    zonaId: row.designer_zona_id ?? null,
  };
}

function mapResumen(row: DesignerResumenRow): DesignerResumen {
  return {
    designer: { id: row.designer_id, ...mapDesigner(row) },
    totalDisenos: Number(row.total_disenos) || 0,
    totalDescargas: Number(row.total_descargas) || 0,
    ratingPromedio: Number(row.rating_promedio) || 0,
  };
}

function paginar<T>(
  data: T[],
  total: number,
  { page, limit }: PaginationParams,
): PaginatedResponse<T> {
  return {
    data,
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

export const productService = {
  // Listado público con búsqueda, filtros y orden: los filtros llegan validados
  // (listProductsSchema) y el repositorio los aplica parametrizados con un ORDER BY de whitelist.
  async getAll(
    pagination: PaginationParams,
    filtros?: ProductListFilters,
  ): Promise<PaginatedResponse<Product>> {
    const offset = (pagination.page - 1) * pagination.limit;
    const { rows, total } = await disenoRepository.getAllProductsPaginated(
      filtros ?? { sortBy: "recientes" },
      pagination.limit,
      offset,
    );
    return paginar(rows.map(mapRowToProduct), total, pagination);
  },

  // archivoUrl solo se incluye para el dueño (respuestas de create/update/patch).
  async getById(
    id: string,
    opts: { incluirArchivo?: boolean } = {},
  ): Promise<Product | null> {
    const row = await disenoRepository.getByIdWithDesigner(id, opts);
    if (!row) return null;
    return mapRowToProduct(row);
  },

  // Lectura pública: excluye diseños eliminados y nunca incluye archivoUrl.
  async getPublicById(id: string): Promise<Product> {
    const product = await this.getById(id);
    if (!product) {
      throw new NotFoundError("Producto no encontrado");
    }
    return product;
  },

  // Un diseño propio (formulario de edición): incluye archivoUrl. Inexistente, eliminado o
  // ajeno responden igual (404) para no revelar la existencia de diseños de otros.
  async getOwnById(id: string, userId: string): Promise<Product> {
    const row = await disenoRepository.getByIdWithDesigner(id, {
      incluirArchivo: true,
      disenadorId: userId,
    });
    if (!row) {
      throw new NotFoundError("Producto no encontrado");
    }
    return mapRowToProduct(row);
  },

  // Resumen público del diseñador (perfil y ficha del producto). 404 si el usuario no existe
  // o no tiene diseños activos.
  async getResumenDisenador(disenadorId: string): Promise<DesignerResumen> {
    const row = await disenoRepository.getResumenDisenador({ id: disenadorId });
    if (!row) {
      throw new NotFoundError("Diseñador no encontrado");
    }
    return mapResumen(row);
  },

  // Igual que getResumenDisenador pero por el nombre público (username, sin distinguir
  // mayúsculas). Los diseñadores sin username se muestran como "Anónimo" y no son buscables.
  async getResumenDisenadorPorNombre(nombre: string): Promise<DesignerResumen> {
    const row = await disenoRepository.getResumenDisenador({
      username: nombre,
    });
    if (!row) {
      throw new NotFoundError("Diseñador no encontrado");
    }
    return mapResumen(row);
  },

  // URL firmada de vida corta para el preview 3D: dueño, comprador con compra pagada o
  // fabricante con orden activa pagada.
  async getArchivoPreview(id: string, userId: string): Promise<ArchivoFirmado> {
    const acceso = await disenoRepository.getAccesoArchivo(id, userId);
    if (!acceso) {
      throw new NotFoundError("Producto no encontrado");
    }
    const esDueno = acceso.disenador_id === userId && !acceso.eliminado_en;
    if (!esDueno && !acceso.es_comprador && !acceso.es_fabricante) {
      throw new ForbiddenError("No autorizado para acceder a este archivo");
    }
    return archivoService.firmarUrl(acceso.archivo_url);
  },

  // Preview degradado, público: solo toca preview_url (nunca archivo_url).
  async getPreviewPublico(id: string): Promise<PreviewFirmado> {
    const fila = await disenoRepository.getPreviewPublico(id);
    if (!fila?.preview_url || esCategoriaPlano(fila.categoria_nombre)) {
      throw new NotFoundError("Vista previa no disponible");
    }
    return archivoService.firmarPreview(fila.preview_url);
  },

  async getByDesigner(
    designerId: string,
    pagination: PaginationParams,
  ): Promise<PaginatedResponse<Product>> {
    const offset = (pagination.page - 1) * pagination.limit;
    const { rows, total } = await disenoRepository.getByDesigner(
      designerId,
      pagination.limit,
      offset,
    );
    return paginar(rows.map(mapRowToProduct), total, pagination);
  },

  async create(data: CreateProductDTO, userId: string): Promise<Product> {
    await verificarUploadsPropios(userId, data);
    const categoria = await catalogoService.resolverCategoria(data.categoria);
    const esPlano = esCategoriaPlano(categoria?.nombre);
    if (esPlano && !esFormatoPlano(data.formato)) {
      throw new ValidationError(MSG_FORMATO_PLANO);
    }
    assertArchivoCoherente(data.archivoUrl, data.formato, esPlano);
    const { tecnologiaId, materialIds } = await resolverTecnologiaYMateriales(
      data.tecnologia,
      data.materiales,
      esPlano,
    );
    const categoriaId = categoria?.id ?? null;

    const newProduct = await disenoRepository.createProduct({
      disenadorId: userId,
      titulo: data.titulo,
      descripcion: data.descripcion,
      imagenUrl: data.imagenUrl,
      archivoUrl: data.archivoUrl,
      precioBase: data.precioBase,
      pesoGramos: data.pesoGramos,
      formato: data.formato,
      especificaciones: data.especificaciones,
      categoriaId,
      tecnologiaId,
      materialIds,
    });
    programarPreview(newProduct.id, data.archivoUrl, esPlano, userId);

    // Obtener el producto con datos del diseñador
    const product = await this.getById(newProduct.id, { incluirArchivo: true });
    return product!;
  },

  async update(
    id: string,
    data: UpdateProductDTO,
    userId: string,
  ): Promise<Product> {
    const existing = await disenoRepository.getById(id);

    if (!existing) {
      throw new NotFoundError("Producto no encontrado");
    }

    if (existing.disenador_id !== userId) {
      throw new ForbiddenError("No autorizado para modificar este diseño");
    }

    // Conservar la URL ya guardada no vuelve a exigir el registro de la subida.
    await verificarUploadsPropios(userId, {
      archivoUrl:
        data.archivoUrl === existing.archivo_url ? null : data.archivoUrl,
      imagenUrl: data.imagenUrl === existing.imagen_url ? null : data.imagenUrl,
    });

    const categoria = await catalogoService.resolverCategoria(data.categoria);
    const esPlano = esCategoriaPlano(categoria?.nombre);
    if (esPlano && !esFormatoPlano(data.formato)) {
      throw new ValidationError(MSG_FORMATO_PLANO);
    }
    assertArchivoCoherente(data.archivoUrl, data.formato, esPlano);
    const { tecnologiaId, materialIds } = await resolverTecnologiaYMateriales(
      data.tecnologia,
      data.materiales,
      esPlano,
    );
    const categoriaId = categoria?.id ?? null;

    const cambiaAPlano =
      esPlano && !esCategoriaPlano(existing.categoria_nombre);
    const updated = await conChequeoCambioAPlano(id, cambiaAPlano, (db) =>
      disenoRepository.updateProduct(
        id,
        userId,
        {
          titulo: data.titulo,
          descripcion: data.descripcion,
          imagenUrl: data.imagenUrl,
          archivoUrl: data.archivoUrl,
          precioBase: data.precioBase,
          pesoGramos: data.pesoGramos,
          formato: data.formato,
          especificaciones: data.especificaciones,
          categoriaId,
          tecnologiaId,
          materialIds,
        },
        db,
      ),
    );
    if (!updated) {
      throw new NotFoundError("Producto no encontrado");
    }
    const cambioArchivo = data.archivoUrl !== existing.archivo_url;
    actualizarPreviewTrasEscritura(
      id,
      updated.preview_url_anterior,
      data.archivoUrl,
      cambioArchivo,
      esPlano,
      userId,
    );

    const product = await this.getById(id, { incluirArchivo: true });
    return product!;
  },

  async partialUpdate(
    id: string,
    data: PartialUpdateProductDTO,
    userId: string,
  ): Promise<Product> {
    const existing = await disenoRepository.getById(id);

    if (!existing) {
      throw new NotFoundError("Producto no encontrado");
    }

    if (existing.disenador_id !== userId) {
      throw new ForbiddenError("No autorizado para modificar este diseño");
    }

    await verificarUploadsPropios(userId, {
      archivoUrl:
        data.archivoUrl === existing.archivo_url ? null : data.archivoUrl,
      imagenUrl: data.imagenUrl === existing.imagen_url ? null : data.imagenUrl,
    });

    // Remover propiedades que no deberían ser actualizables
    const { tecnologia, materiales, categoria, ...rest } = data;
    const updates: Record<string, unknown> = { ...rest };
    delete updates.id;
    delete updates.disenadorId;

    let categoriaNombre: string | null = existing.categoria_nombre ?? null;
    if (categoria !== undefined) {
      const resuelta = await catalogoService.resolverCategoria(categoria);
      updates.categoriaId = resuelta?.id ?? null;
      categoriaNombre = resuelta?.nombre ?? null;
    }
    const esPlano = esCategoriaPlano(categoriaNombre);

    const tecnologiaId = await resolverTecnologiaParcial(
      tecnologia,
      materiales !== undefined,
      existing.tecnologia_id,
      updates,
    );

    await validarReglasDeCategoria({
      disenoId: id,
      esPlano,
      formato: data.formato ?? existing.formato,
      tecnologiaId,
      materialesIndicados: materiales !== undefined,
      categoriaAnterior: existing.categoria_nombre,
    });

    if (
      data.archivoUrl !== undefined ||
      data.formato !== undefined ||
      categoria !== undefined
    ) {
      assertArchivoCoherente(
        data.archivoUrl ?? existing.archivo_url,
        data.formato ?? existing.formato,
        esPlano,
      );
    }

    const materialIds = await resolverMaterialIdsParcial(
      materiales,
      tecnologiaId,
    );

    const cambiaAPlano =
      esPlano && !esCategoriaPlano(existing.categoria_nombre);
    const updated = await conChequeoCambioAPlano(id, cambiaAPlano, (db) =>
      disenoRepository.partialUpdateProduct(
        id,
        userId,
        updates,
        materialIds,
        db,
      ),
    );

    if (!updated) {
      throw new NotFoundError("Producto no encontrado o sin cambios válidos");
    }
    const cambioArchivo =
      data.archivoUrl !== undefined && data.archivoUrl !== existing.archivo_url;
    actualizarPreviewTrasEscritura(
      id,
      updated.preview_url_anterior,
      data.archivoUrl ?? existing.archivo_url,
      cambioArchivo,
      esPlano,
      userId,
    );

    const product = await this.getById(id, { incluirArchivo: true });
    return product!;
  },

  async delete(id: string, userId: string): Promise<void> {
    const existing = await disenoRepository.getById(id);

    if (!existing) {
      throw new NotFoundError("Producto no encontrado");
    }

    if (existing.disenador_id !== userId) {
      throw new ForbiddenError("No autorizado para eliminar este diseño");
    }

    const deleted = await disenoRepository.deleteProduct(id, userId);

    if (!deleted) {
      throw new NotFoundError("Producto no encontrado");
    }
    void descartarPreview(id, deleted.preview_url);
  },
};
