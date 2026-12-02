export interface ProductSpecificaciones {
  dimensiones: string;
  dificultad: string;
  // Horas enteras (1-500): impresión 3D o fabricación CNC.
  tiempoImpresion: number;
  soportes: string;
  configuracion: {
    layer: string;
    infill: string;
  };
}

export interface ProductDesigner {
  initials: string;
  name: string;
  tagline: string;
  zonaId: number | null;
}

export interface Product {
  id: string;
  designerId: string;
  title: string;
  description: string;
  imageUrl: string;
  rating: number;
  reviewCount: number;
  downloads: number;
  price: number;
  // null solo en diseños cargados antes de que el peso fuera obligatorio.
  pesoGramos: number | null;
  format: string;
  categoria?: string;
  // null (y materiales []) en planos técnicos sin tecnología.
  tecnologia: string | null;
  materiales: string[];
  archivoUrl?: string;
  specs: ProductSpecificaciones | null;
  designer: ProductDesigner;
}

export interface CreateProductDTO {
  disenadorId?: string;
  titulo: string;
  descripcion?: string;
  imagenUrl?: string;
  archivoUrl: string;
  precioBase: number;
  pesoGramos: number;
  formato?: string;
  categoria?: string;
  // Obligatorios salvo en la categoría "Planos técnicos".
  tecnologia?: string;
  materiales?: string[];
  especificaciones?: ProductSpecificaciones;
}

export type UpdateProductDTO = CreateProductDTO;
export type PartialUpdateProductDTO = Partial<CreateProductDTO>;

// Orden del listado público (GET /productos). "recientes" es el default.
export type ProductSortBy =
  | "recientes"
  | "price_asc"
  | "price_desc"
  | "rating"
  | "downloads";

// Filtros ya validados (listProductsSchema) del listado público; los ausentes no filtran.
export interface ProductListFilters {
  q?: string;
  categoria?: string;
  precioMin?: number;
  precioMax?: number;
  ratingMin?: number;
  // Solo los diseños de este diseñador (usuarios.id).
  disenadorId?: string;
  sortBy: ProductSortBy;
}

// Diseñador en respuestas públicas: nunca incluye email ni otros datos privados.
export interface PublicDesigner extends ProductDesigner {
  id: string;
}

// Resumen público de un diseñador, calculado sobre sus diseños activos (no eliminados).
export interface DesignerResumen {
  designer: PublicDesigner;
  totalDisenos: number;
  totalDescargas: number;
  // Promedio de rating de sus diseños activos, redondeado a 2 decimales (0 si no hay).
  ratingPromedio: number;
}

// Criterio de búsqueda del diseñador para el resumen: por id o por username (sin mayúsculas).
export type DesignerLookup = { id: string } | { username: string };

// Fila cruda del agregado del resumen (pg devuelve COUNT/SUM/ROUND como string).
export interface DesignerResumenRow {
  designer_id: string;
  designer_name: string | null;
  designer_tagline: string | null;
  designer_zona_id: number | null;
  total_disenos: string | number;
  total_descargas: string | number;
  rating_promedio: string | number;
}
