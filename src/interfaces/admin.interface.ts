// Tipos del panel de administración (/api/v1/admin). Montos siempre en centavos enteros.
import {
  EstadoCompra,
  EstadoMovimiento,
  EstadoPago,
  TipoCompra,
  TipoMovimiento,
} from "./pago.interface";
import {
  EstadoOrdenFabricacion,
  ResolucionDisputa,
} from "./orden-fabricacion.interface";

export interface UsuarioRef {
  id: string;
  email: string;
}

export interface UsuarioRefConUsername extends UsuarioRef {
  username: string | null;
}

// ── Resumen ──────────────────────────────────────────────────────────────────
export interface ResumenAdmin {
  totalCobradoCentavos: number;
  pagosAprobados: number;
  comisionesPlataformaCentavos: number;
  retenidoCentavos: number;
  pendientePayoutCentavos: number;
  pendientePayoutPagableCentavos: number;
  pagadoCentavos: number;
  disputasAbiertas: number;
  reembolsosPendientes: number;
  pagosEnRevision: number;
  ordenesEnRevision: number;
  generadoEn: string;
}

export interface ResumenAdminRow {
  total_cobrado: string;
  pagos_aprobados: string;
  comisiones: string;
  retenido: string;
  pendiente_payout: string;
  pendiente_payout_pagable: string;
  pagado: string;
  disputas_abiertas: string;
  reembolsos_pendientes: string;
  pagos_en_revision: string;
  ordenes_en_revision: string;
}

// ── Compras ──────────────────────────────────────────────────────────────────
export interface FiltrosComprasAdmin {
  estado?: EstadoCompra;
  tipo?: TipoCompra;
  desde?: Date;
  hasta?: Date;
  q?: string;
}

export interface CompraAdminRow {
  id: string;
  fecha: string | null;
  tipo: TipoCompra;
  estado: EstadoCompra;
  monto_centavos: string | null;
  moneda: string;
  comprador_id: string;
  comprador_email: string;
  disenador_id: string;
  disenador_email: string;
  disenador_username: string | null;
  diseno_id: string;
  diseno_titulo: string;
  ultimo_pago_id: string | null;
  ultimo_pago_estado: EstadoPago | null;
  orden_id: string | null;
  orden_estado: EstadoOrdenFabricacion | null;
  fabricante_id: string | null;
  fabricante_email: string | null;
}

export interface OrdenActivaResumen {
  id: string;
  estado: EstadoOrdenFabricacion;
  fabricante: UsuarioRef;
}

export interface CompraAdminItem {
  id: string;
  fecha: string | null;
  tipo: TipoCompra;
  estado: EstadoCompra;
  montoCentavos: number | null;
  moneda: string;
  comprador: UsuarioRef;
  disenador: UsuarioRefConUsername;
  diseno: { id: string; titulo: string };
  ultimoPago: { id: string; estado: EstadoPago } | null;
  ordenActiva: OrdenActivaResumen | null;
}

export interface CompraAdminDetalleRow extends CompraAdminRow {
  material_nombre: string | null;
  pagada_en: string | null;
  cancelada_en: string | null;
  entrega_confirmada: boolean;
  entregado_en: string | null;
  fondos_liberados: boolean;
  fondos_liberados_en: string | null;
}

export interface PagoAdminRow {
  id: string;
  orden_id: string | null;
  mp_payment_id: string | null;
  mp_preference_id: string | null;
  estado: EstadoPago;
  monto_centavos: string;
  moneda: string;
  mp_status: string | null;
  mp_status_detail: string | null;
  reembolso_pendiente: boolean;
  motivo_reembolso: string | null;
  mp_refund_id: string | null;
  aprobado_en: string | null;
  reembolsado_en: string | null;
  revision_admin: boolean;
  revision_motivo: string | null;
  payouts_pagados_al_reembolsar: number;
  revision_resuelta_por: string | null;
  revision_resuelta_por_email: string | null;
  revision_resuelta_en: string | null;
  revision_nota: string | null;
  creado_en: string;
  actualizado_en: string;
}

export interface ResolucionRevision {
  admin: UsuarioRef;
  resueltaEn: string;
  nota: string;
}

export interface PagoAdmin {
  id: string;
  ordenId: string | null;
  mpPaymentId: string | null;
  mpPreferenceId: string | null;
  estado: EstadoPago;
  montoCentavos: number;
  moneda: string;
  mpStatus: string | null;
  mpStatusDetail: string | null;
  reembolsoPendiente: boolean;
  motivoReembolso: string | null;
  mpRefundId: string | null;
  aprobadoEn: string | null;
  reembolsadoEn: string | null;
  revision: {
    enRevision: boolean;
    motivo: string | null;
    payoutsPagadosAlReembolsar: number;
    resolucion: ResolucionRevision | null;
  };
  creadoEn: string;
  actualizadoEn: string;
}

export interface MovimientoAdminRow {
  id: string;
  pago_id: string;
  orden_id: string | null;
  usuario_id: string | null;
  usuario_email: string | null;
  tipo: TipoMovimiento;
  monto_centavos: string;
  estado: EstadoMovimiento;
  payout_referencia: string | null;
  payout_destino: string | null;
  payout_admin_id: string | null;
  payout_admin_email: string | null;
  payout_lote_id: string | null;
  liberado_en: string | null;
  liberable_desde: string | null;
  pagado_en: string | null;
  creado_en: string;
}

export interface MovimientoAdmin {
  id: string;
  pagoId: string;
  ordenId: string | null;
  tipo: TipoMovimiento;
  estado: EstadoMovimiento;
  montoCentavos: number;
  // null = plataforma.
  usuario: UsuarioRef | null;
  payoutReferencia: string | null;
  payoutDestino: string | null;
  payoutAdmin: UsuarioRef | null;
  payoutLoteId: string | null;
  creadoEn: string;
  liberadoEn: string | null;
  liberableDesde: string | null;
  pagadoEn: string | null;
}

export interface OrdenAdminRow {
  id: string;
  estado: EstadoOrdenFabricacion;
  fabricante_id: string;
  fabricante_email: string;
  precio_acordado: string | null;
  creado_en: string;
  cerrado_en: string | null;
  confirmada_en: string | null;
  entregado_en: string | null;
  disputa_motivo: string | null;
  disputa_abierta_por: string | null;
  disputa_abierta_por_email: string | null;
  disputa_abierta_en: string | null;
  disputa_resolucion: ResolucionDisputa | null;
  disputa_resuelta_por: string | null;
  disputa_resuelta_por_email: string | null;
  disputa_resuelta_en: string | null;
  disputa_nota: string | null;
  requiere_revision_admin: boolean;
  revision_motivo: string | null;
  revision_desde: string | null;
  revision_resuelta_por: string | null;
  revision_resuelta_por_email: string | null;
  revision_resuelta_en: string | null;
  revision_nota: string | null;
}

export interface OrdenAdmin {
  id: string;
  estado: EstadoOrdenFabricacion;
  fabricante: UsuarioRef;
  // Pesos (NUMERIC heredado), igual que en el resto de la API de órdenes.
  precioAcordado: number | null;
  creadoEn: string;
  cerradoEn: string | null;
  confirmadaEn: string | null;
  entregadoEn: string | null;
  disputa: {
    motivo: string;
    abiertaPor: UsuarioRef | null;
    abiertaEn: string | null;
    resolucion: ResolucionDisputa | null;
    resueltaPor: UsuarioRef | null;
    resueltaEn: string | null;
    nota: string | null;
  } | null;
  revision: {
    enRevision: boolean;
    motivo: string | null;
    desde: string | null;
    resolucion: ResolucionRevision | null;
  };
}

export interface CompraAdminDetalle extends CompraAdminItem {
  material: string | null;
  pagadaEn: string | null;
  canceladaEn: string | null;
  entregaConfirmada: boolean;
  entregadoEn: string | null;
  fondosLiberados: boolean;
  fondosLiberadosEn: string | null;
  pagos: PagoAdmin[];
  movimientos: MovimientoAdmin[];
  ordenes: OrdenAdmin[];
}

// ── Payouts ──────────────────────────────────────────────────────────────────
export type MotivoNoPagable =
  | "en_retencion"
  | "cuenta_no_configurada"
  | "cuenta_en_cooldown";

export interface VendedorPendienteRow {
  usuario_id: string;
  email: string;
  username: string | null;
  cuenta_mercadopago: string | null;
  cuenta_mercadopago_actualizada_en: string | null;
  cantidad: string;
  total: string;
}

export interface MovimientoPendienteVendedorRow {
  id: string;
  usuario_id: string;
  tipo: TipoMovimiento;
  monto_centavos: string;
  compra_id: string;
  orden_id: string | null;
  liberado_en: string | null;
  liberable_desde: string | null;
}

export interface MovimientoPendienteVendedor {
  id: string;
  tipo: TipoMovimiento;
  montoCentavos: number;
  compraId: string;
  ordenId: string | null;
  liberadoEn: string | null;
  liberableDesde: string | null;
  pagable: boolean;
  motivos: MotivoNoPagable[];
}

export interface PayoutsPorVendedor {
  usuario: UsuarioRefConUsername & { cuentaMercadopago: string | null };
  cuentaEnCooldown: boolean;
  cuentaHabilitadaDesde: string | null;
  cantidad: number;
  totalCentavos: number;
  pagableCentavos: number;
  movimientosPagables: string[];
  movimientosNoPagables: { id: string; montoCentavos: number; motivos: MotivoNoPagable[] }[];
  movimientos: MovimientoPendienteVendedor[];
}

export interface PayoutLoteRow {
  id: string;
  usuario_id: string;
  usuario_email: string;
  usuario_username: string | null;
  referencia: string;
  destino: string;
  monto_total_centavos: string;
  cantidad: number;
  admin_id: string;
  admin_email: string;
  creado_en: string;
}

export interface MovimientoLote {
  id: string;
  tipo: TipoMovimiento;
  estado: EstadoMovimiento;
  montoCentavos: number;
  compraId: string;
  ordenId: string | null;
  pagadoEn: string | null;
}

export interface PayoutLote {
  id: string;
  referencia: string;
  destino: string;
  montoTotalCentavos: number;
  cantidad: number;
  creadoEn: string;
  usuario: UsuarioRefConUsername;
  admin: UsuarioRef;
  movimientos: MovimientoLote[];
}

export interface PayoutLoteResultado {
  lote: PayoutLote;
  // true si el lote ya existía (misma referencia y mismos movimientos): no se registró nada nuevo.
  idempotente: boolean;
}

export interface FiltrosHistorialPayouts {
  usuarioId?: string;
  desde?: Date;
  hasta?: Date;
  referencia?: string;
}

export interface PayoutHistorialRow {
  id: string;
  tipo: TipoMovimiento;
  monto_centavos: string;
  compra_id: string;
  orden_id: string | null;
  pagado_en: string;
  payout_referencia: string;
  payout_destino: string;
  payout_lote_id: string | null;
  usuario_id: string;
  usuario_email: string;
  usuario_username: string | null;
  payout_admin_id: string | null;
  payout_admin_email: string | null;
}

export interface PayoutHistorialItem {
  id: string;
  tipo: TipoMovimiento;
  montoCentavos: number;
  compraId: string;
  ordenId: string | null;
  pagadoEn: string;
  referencia: string;
  destino: string;
  loteId: string | null;
  vendedor: UsuarioRefConUsername;
  // null en payouts registrados antes de auditar el admin.
  admin: UsuarioRef | null;
}

// ── Revisiones ───────────────────────────────────────────────────────────────
export type EstadoRevisionFiltro = "pendientes" | "resueltas";

export interface RevisionPagoRow {
  id: string;
  compra_id: string;
  orden_id: string | null;
  estado: EstadoPago;
  monto_centavos: string;
  moneda: string;
  mp_status: string | null;
  reembolso_pendiente: boolean;
  revision_motivo: string | null;
  payouts_pagados_al_reembolsar: number;
  revision_resuelta_por: string | null;
  revision_resuelta_por_email: string | null;
  revision_resuelta_en: string | null;
  revision_nota: string | null;
  creado_en: string;
  actualizado_en: string;
  compra_estado: EstadoCompra;
  compra_tipo: TipoCompra;
  compra_monto_centavos: string | null;
  comprador_id: string;
  comprador_email: string;
  disenador_id: string;
  disenador_email: string;
}

export interface RevisionPagoItem {
  id: string;
  compraId: string;
  ordenId: string | null;
  estado: EstadoPago;
  montoCentavos: number;
  moneda: string;
  mpStatus: string | null;
  reembolsoPendiente: boolean;
  motivo: string | null;
  payoutsPagadosAlReembolsar: number;
  creadoEn: string;
  actualizadoEn: string;
  compra: {
    id: string;
    estado: EstadoCompra;
    tipo: TipoCompra;
    montoCentavos: number | null;
  };
  comprador: UsuarioRef;
  disenador: UsuarioRef;
  resolucion: ResolucionRevision | null;
}

export interface RevisionOrdenRow {
  id: string;
  compra_id: string;
  estado: EstadoOrdenFabricacion;
  precio_acordado: string | null;
  revision_motivo: string | null;
  revision_desde: string | null;
  confirmada_en: string | null;
  revision_resuelta_por: string | null;
  revision_resuelta_por_email: string | null;
  revision_resuelta_en: string | null;
  revision_nota: string | null;
  compra_estado: EstadoCompra;
  compra_monto_centavos: string | null;
  comprador_id: string;
  comprador_email: string;
  fabricante_id: string;
  fabricante_email: string;
}

export interface RevisionOrdenItem {
  id: string;
  compraId: string;
  estado: EstadoOrdenFabricacion;
  precioAcordado: number | null;
  motivo: string | null;
  revisionDesde: string | null;
  confirmadaEn: string | null;
  compra: {
    id: string;
    estado: EstadoCompra;
    montoCentavos: number | null;
  };
  comprador: UsuarioRef;
  fabricante: UsuarioRef;
  resolucion: ResolucionRevision | null;
}

export interface ResolverRevisionResultado<T> {
  data: T;
  // true si ya estaba resuelta con la misma nota (no se modificó nada).
  idempotente: boolean;
}

// ── Administradores ──────────────────────────────────────────────────────────
export interface AdministradorRow {
  id: string;
  email: string;
  username: string | null;
  creado_en: string;
  creado_por_admin_id: string | null;
  creado_por_email: string | null;
}

export interface Administrador {
  id: string;
  email: string;
  username: string | null;
  creadoEn: string;
  creadoPor: UsuarioRef | null;
}

export interface CrearAdministradorDTO {
  email: string;
  password: string;
  username?: string;
}

export interface AdministradorRevocado {
  id: string;
  email: string;
  rolPrincipal: "comprador";
}
