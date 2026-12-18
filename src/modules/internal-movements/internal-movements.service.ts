import {
  Inject,
  Injectable,
  NotFoundException,
  BadRequestException,
  Optional,
  Logger,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { COMMS_EVENTO_EMPLEADO, COMMS_EVENTO_ESTATUS, emitirHecho, HechoEmpleado } from 'src/common/events/comms-hechos';
import { emitirHechoCarrera } from 'src/common/events/career-hechos';
import { PrismaService } from 'src/prisma/prisma.service';
import { ActiveUserDto } from '../auth/dto/active-user.dto';
import { CreateInternalMovementDto } from './dto/create-internal-movement.dto';
import { NotificationDispatcher } from '../notifications/notification.dispatcher';
import { ApprovalsService } from '../approvals/approvals.service';
import { QueryInternalMovementsDto } from './dto/query-internal-movements.dto';
import { Prisma } from 'generated/prisma/client';
import { obtenerIniciales } from '../approvals/utils/approvals.utils';
import { ModuloOrigenEnum } from '../approvals/enums/approval-origin.enum';
import { GetInternalMovementRequestDetailDto } from './dto/get-internal-movement-request.detail.dto';
import { CreateStaffReductionMovementDto } from './dto/create-staff-reduction-movement.dto';
import { MediaPathService } from 'src/common/services/media-path.service';
import { NotifyStaffReductionDocumentDto } from './dto/notify-staff-reduction-document.dto';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { ExcelColumn, ExcelExportService } from 'src/common/services/excel-export.service';
import { ExportInternalMovementsFilters } from './interfaces/internal-movements.interfaces';

@Injectable()
export class InternalMovementsService {
  constructor(
    private prisma: PrismaService,
    private readonly mediaPathService: MediaPathService,
    private readonly approvalsService: ApprovalsService,
    private readonly notifications: NotificationDispatcher,
    private readonly configService: ConfigService,
    private readonly excelExportService: ExcelExportService,
    @Optional() @Inject(EventEmitter2) private readonly eventos?: EventEmitter2,
  ) { }

  private readonly logger = new Logger(InternalMovementsService.name);

  async findAll(
    activeUser: ActiveUserDto,
    companyId: number,
    query: QueryInternalMovementsDto,
  ) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 10));
    const search = query.search?.trim();
    const status = query.status;
    const siteId = query.siteId;
    const positionId = query.positionId;
    const areaId = query.areaId;
    const tipoMovimientoId = query.tipoMovimientoId;

    const andConditions: Prisma.MovimientosInternosWhereInput[] = [
      {
        idTenant: activeUser.idTenant,
        idEmpresa: companyId,
      },
    ];

    if (status) {
      andConditions.push({ estatus: status });
    }

    if (tipoMovimientoId) {
      andConditions.push({ idTipoMovimiento: tipoMovimientoId });
    }

    // Filtros relacionados con el empleado: site, puesto y área (vía puesto)
    const empleadoWhere: Prisma.EmpleadosWhereInput = {};
    let tieneFiltroEmpleado = false;

    if (siteId) {
      empleadoWhere.idSite = siteId;
      tieneFiltroEmpleado = true;
    }

    if (positionId) {
      empleadoWhere.idPuesto = positionId;
      tieneFiltroEmpleado = true;
    }

    if (areaId) {
      empleadoWhere.CatPuestos = {
        idArea: areaId,
      };
      tieneFiltroEmpleado = true;
    }

    if (tieneFiltroEmpleado) {
      andConditions.push({
        Empleados: empleadoWhere,
      });
    }

    if (search) {
      andConditions.push({
        OR: [
          { motivo: { contains: search } },
          { CatTipoMovimiento: { nombre: { contains: search } } },
          { CatTipoMovimiento: { codigo: { contains: search } } },
          { Empleados: { nombre: { contains: search } } },
          { Empleados: { primerApellido: { contains: search } } },
          { Empleados: { segundoApellido: { contains: search } } },
        ],
      });
    }

    const where: Prisma.MovimientosInternosWhereInput = {
      AND: andConditions,
    };

    const [total, movimientos] = await this.prisma.$transaction([
      this.prisma.movimientosInternos.count({
        where,
      }),
      this.prisma.movimientosInternos.findMany({
        where,
        include: {
          Empleados: {
            select: {
              idEmpleado: true,
              numeroEmpleado: true,
              nombre: true,
              primerApellido: true,
              segundoApellido: true,
              idJefeInmediato: true,
              idSite: true,
              idPuesto: true,
              CatPuestos: {
                select: {
                  idPuesto: true,
                  idArea: true,
                },
              },
            },
          },
          CatTipoMovimiento: true,
        },
        orderBy: [
          { fechaRegistro: 'desc' },
          { idMovimiento: 'desc' },
        ],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    const requests = movimientos.map((movimiento) => {
      const empleado = movimiento.Empleados;

      const nombre = empleado?.nombre?.trim() ?? '';
      const primerApellido = empleado?.primerApellido?.trim() ?? '';
      const segundoApellido = empleado?.segundoApellido?.trim() ?? '';

      const empleadoNombreCompleto = [
        nombre,
        primerApellido,
        segundoApellido,
      ]
        .filter(Boolean)
        .join(' ');

      return {
        idOrigen: movimiento.idMovimiento,
        origenModulo: ModuloOrigenEnum.MOVIMIENTO_INTERNO,
        idEmpleado: empleado?.idEmpleado ?? movimiento.idEmpleado,
        numeroEmpleado: empleado?.numeroEmpleado ?? 'Sin número de empleado',
        empleadoNombreCompleto:
          empleadoNombreCompleto || 'Sin empleado',
        empleadoIniciales: obtenerIniciales(nombre, primerApellido),
        comentarioOMotivo: movimiento.motivo ?? null,
        idTipoMovimiento: movimiento.idTipoMovimiento,
        tipoMovimientoNombre:
          movimiento.CatTipoMovimiento?.nombre ?? 'Movimiento interno',
        codigoTipoSolicitud:
          movimiento.CatTipoMovimiento?.codigo ?? 'MOVIMIENTO_INTERNO',
        estatusCodigo: movimiento.estatus,
        estatusNombre: movimiento.estatus,
        fechaSolicitud: movimiento.fechaRegistro,
        solicitud: movimiento,
      };
    });

    const totalPages = Math.ceil(total / limit);

    return {
      requests,
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  async getInternalMovementRequestDetail(activeUser: ActiveUserDto, companyId: number, query: GetInternalMovementRequestDetailDto) {
    if (query.origenModulo !== 'MOVIMIENTO_INTERNO') {
      throw new BadRequestException('El módulo de la solicitud no es válido.');
    }

    const movimiento = await this.prisma.movimientosInternos.findFirst({
      where: {
        idMovimiento: query.idOrigen,
        idTenant: activeUser.idTenant,
        idEmpresa: companyId,
      },
      include: {
        Empleados: {
          select: {
            idEmpleado: true,
            nombre: true,
            primerApellido: true,
            segundoApellido: true,
          },
        },
        CatTipoMovimiento: {
          select: {
            nombre: true,
            codigo: true,
          },
        },
      },
    });

    if (!movimiento) {
      throw new NotFoundException('El movimiento interno no existe.');
    }

    const empleado = movimiento.Empleados;

    const nombreCompleto = [empleado?.nombre, empleado?.primerApellido, empleado?.segundoApellido].filter(Boolean).join(' ');

    const request = {
      idOrigen: movimiento.idMovimiento,
      origenModulo: ModuloOrigenEnum.MOVIMIENTO_INTERNO,
      idEmpleado: empleado?.idEmpleado ?? movimiento.idEmpleado,
      empleadoNombreCompleto: nombreCompleto || 'Sin empleado',
      empleadoIniciales: obtenerIniciales(empleado?.nombre ?? '', empleado?.primerApellido ?? ''),
      comentarios: movimiento.motivo ?? null,
      idTipoMovimiento: movimiento.idTipoMovimiento,
      tipoMovimientoNombre: movimiento.CatTipoMovimiento?.nombre ?? 'Movimiento interno',
      codigoTipoSolicitud: movimiento.CatTipoMovimiento?.codigo ?? 'MOVIMIENTO_INTERNO',
      estatusCodigo: movimiento.estatus,
      estatusNombre: movimiento.estatus,
      fechaSolicitud: movimiento.fechaRegistro,
      pasoActual: movimiento.pasoActual ?? 1,
    };

    return this.obtenerDetalleMovimientoAutorizado(
      activeUser,
      companyId,
      request,
      false
    );
  }

  async createMovementRequest(
    user: ActiveUserDto,
    companyId: number,
    dto: CreateInternalMovementDto,
  ) {
    const employeeId = dto.idEmpleado;

    // 1. Identificar al solicitante activo en el tenant.
    const empleadosSolicitante = await this.prisma.empleados.findMany({
      where: {
        idUsuario: user.uuid,
        idTenant: user.idTenant,
        activo: true,
      },
      select: {
        idEmpleado: true,
        idEmpresa: true,
      },
    });

    const requesterEmployee =
      empleadosSolicitante.find((emp) => emp.idEmpresa === companyId) ??
      empleadosSolicitante[0];

    if (!requesterEmployee) {
      throw new NotFoundException(
        'El usuario en sesión no cuenta con un empleado activo en este tenant.',
      );
    }

    // 2. Validar el tipo de movimiento.
    const tipoMovimiento = await this.prisma.catTipoMovimiento.findFirst({
      where: {
        nombre: dto.tipoMovimiento,
        idModuloFlujo: 2,
        activo: true,
      },
    });

    if (!tipoMovimiento) {
      throw new BadRequestException(
        'El tipo de movimiento no existe, está inactivo o no pertenece al módulo de movimientos internos.',
      );
    }

    // 3. Crear la solicitud sin modificar al empleado.
    const movimiento = await this.prisma.$transaction(async (tx) => {
      const empleadoActual = await tx.empleados.findFirst({
        where: {
          idEmpleado: employeeId,
          idEmpresa: companyId,
          idTenant: user.idTenant,
          activo: true,
        },
        include: {
          CatPuestos: true,
        },
      });

      if (!empleadoActual) {
        throw new NotFoundException(
          `No se encontró el empleado ${employeeId} activo en esta empresa.`,
        );
      }

      // Obtener los datos actuales para conservarlos como referencia.
      const salarioActual = await tx.historialSalarios.findFirst({
        where: {
          idEmpleado: employeeId,
          actual: true,
        },
      });

      let idAreaNueva: number | null = null;

      if (dto.idPuestoNuevo != null) {
        const puestoNuevo = await tx.catPuestos.findUnique({
          where: {
            idPuesto: dto.idPuestoNuevo,
          },
          select: {
            idArea: true,
          },
        });

        if (!puestoNuevo) {
          throw new BadRequestException(
            'El puesto nuevo especificado no existe.',
          );
        }

        idAreaNueva = puestoNuevo.idArea;
      }

      // Guardar la solicitud. No se actualiza Empleados ni salarios aquí.
      const nuevaSolicitud = await tx.movimientosInternos.create({
        data: {
          idTenant: user.idTenant,
          idEmpresa: companyId,
          idEmpleado: employeeId,
          idTipoMovimiento: tipoMovimiento.idTipoMovimiento,
          solicitadoPorIdEmpleado: requesterEmployee.idEmpleado,
          fechaEfectiva: dto.fechaEfectiva ? new Date(dto.fechaEfectiva) : null,
          idPuestoAnterior: empleadoActual.idPuesto,
          idPuestoNuevo: dto.idPuestoNuevo ?? null,
          idAreaAnterior: empleadoActual.CatPuestos?.idArea ?? null,
          idAreaNueva,
          idJefeAnterior: empleadoActual.idJefeInmediato,
          idJefeNuevo: dto.idJefeNuevo ?? empleadoActual.idJefeInmediato,
          idEmpresaAnterior: empleadoActual.idEmpresa,
          idEmpresaNueva: dto.idEmpresaNueva ?? null,
          idSiteAnterior: empleadoActual.idSite,
          idSiteNuevo: dto.idSiteNuevo ?? null,
          salarioBrutoAnterior: salarioActual?.salarioBruto ?? null,
          salarioBrutoNuevo: dto.salarioBrutoNuevo ?? null,
          salarioNetoAnterior: salarioActual?.salarioNeto ?? null,
          salarioNetoNuevo: dto.salarioNetoNuevo ?? null,
          idTipoMoneda: dto.idTipoMoneda ?? null,
          idPeriodicidadPago: dto.idPeriodicidadPago ?? null,
          motivo: dto.motivo ?? null,
          idPlanCarrera: dto.idPlanCarrera ?? null,
          estatus: 'PENDIENTE',
          pasoActual: 1,
          totalPasos: 1,
          idAprobador: null,
          fechaRespuesta: null,
          motivoRechazo: null,
          idUsuarioAutorizo: null,
        },
      });

      await tx.historicoMovimientos.create({
        data: {
          idUsuario: user.id,
          idEmpresa: companyId,
          accion: 'SOLICITUD_MOVIMIENTO',
          tablaOrigen: 'MovimientosInternos',
          idRegistro: String(nuevaSolicitud.idMovimiento),
          descripcion:
            `${user.first_name} ${user.last_name} solicitó ` +
            `${tipoMovimiento.nombre} para el empleado ${employeeId}.`,
          fechaCreacion: new Date(),
        },
      });

      return nuevaSolicitud;
    });

    // 4. Ejecutar el motor de aprobación después de crear la solicitud.
    // idMovimiento funciona como identificador de esta solicitud.
    const resultadoAprobacion = await this.approvalsService.aprobarAutomaticamenteSinFlujoAprobacion(
      user.idTenant,
      companyId,
      tipoMovimiento.idTipoMovimiento,
      movimiento.idMovimiento,
      'MOVIMIENTO_INTERNO',
    );

    // 5. Solo aplicar los cambios al empleado si fue aprobada
    // automáticamente por no existir un flujo configurado.
    if (resultadoAprobacion == 'Solicitud aprobada automaticamente por falta de flujo de aprobación.') {
      await this.aplicarMovimientoAEmpleado(movimiento.idMovimiento, user);
    }

    // 6. Devolver el estado real de la solicitud.
    const solicitudActualizada =
      await this.prisma.movimientosInternos.findUnique({
        where: {
          idMovimiento: movimiento.idMovimiento,
        },
      });

    if (solicitudActualizada?.estatus && solicitudActualizada.estatus !== 'PENDIENTE' && user.idTenant) {
      emitirHecho(this.eventos, COMMS_EVENTO_ESTATUS, {
        origen: 'MOVIMIENTO_INTERNO',
        idTenant: user.idTenant,
        idEmpresa: companyId,
        idEmpleado: solicitudActualizada.idEmpleado,
        idSolicitud: solicitudActualizada.idMovimiento,
        estatus: solicitudActualizada.estatus,
        solicitud: 'movimiento interno',
      });
    }

    return {
      message: resultadoAprobacion == 'Solicitud aprobada automaticamente por falta de flujo de aprobación.'
        ? 'Movimiento aprobado automáticamente y aplicado al empleado.'
        : 'Solicitud de movimiento registrada y enviada al flujo de aprobación.',
      data: solicitudActualizada,
    };
  }



  async createStaffReductionMovement(
    activeUser: ActiveUserDto,
    companyId: number,
    dto: CreateStaffReductionMovementDto,
    archivos: Express.Multer.File[],
  ) {
    const employeeId = dto.employeeId;
    const TIPO_MOVIMIENTO_BAJA = 'Baja de Personal';

    const archivosRecibidos = archivos ?? [];
    const metadata = dto.archivosMetadata ?? [];
    const documentosGenerados = Object.entries(
      dto.bajaDocumentosGenerados ?? {},
    );

    const esCandidatoRecontratacion = Boolean(dto.esCandidatoRecontratacion);
    const comentarioRecontratacion = dto.comentarioRecontratacion?.trim() || null;

    // Documentos opcionales: solo validamos consistencia si vienen archivos o metadata.
    if (metadata.length !== archivosRecibidos.length) {
      throw new BadRequestException(
        'La metadata de los archivos no coincide con los documentos recibidos.',
      );
    }

    // Validar índices únicos y correspondencia con los archivos recibidos.
    const indices = new Set<number>();

    for (const item of metadata) {
      if (
        !Number.isInteger(item.indice) ||
        item.indice < 0 ||
        item.indice >= archivosRecibidos.length ||
        indices.has(item.indice)
      ) {
        throw new BadRequestException(
          'La metadata contiene índices de archivo inválidos o duplicados.',
        );
      }

      indices.add(item.indice);

      const archivo = archivosRecibidos[item.indice];

      if (!archivo?.buffer) {
        throw new BadRequestException(
          `El archivo ${item.nombreArchivo} no contiene datos.`,
        );
      }

      const nombreMetadata = this.normalizarNombreArchivo(item.nombreArchivo);
      const nombreArchivo = this.normalizarNombreArchivo(archivo.originalname);

      if (
        nombreMetadata !== nombreArchivo ||
        Number(item.tamano) !== Number(archivo.size) ||
        item.tipo !== archivo.mimetype
      ) {
        throw new BadRequestException(
          `La metadata no coincide con el archivo ${item.nombreArchivo}.`,
        );
      }
    }

    const solicitante = await this.prisma.empleados.findFirst({
      where: {
        idUsuario: activeUser.uuid,
        idTenant: activeUser.idTenant,
        activo: true,
      },
      orderBy: [
        // Prioriza si por algún caso existe registro en la empresa actual, y si no, toma el del tenant
        { idEmpresa: companyId === undefined ? 'asc' : 'asc' },
        { idEmpleado: 'asc' },
      ],
      select: {
        idEmpleado: true,
        idEmpresa: true,
      },
    });

    if (!solicitante) {
      throw new NotFoundException(
        'El usuario en sesión no cuenta con un empleado activo en este tenant.',
      );
    }

    const tipoMovimiento = await this.prisma.catTipoMovimiento.findFirst({
      where: {
        nombre: TIPO_MOVIMIENTO_BAJA,
        idModuloFlujo: 2,
        activo: true,
      },
    });

    if (!tipoMovimiento) {
      throw new BadRequestException(
        `El tipo de movimiento "${TIPO_MOVIMIENTO_BAJA}" no existe, está inactivo o no pertenece al módulo de movimientos internos.`,
      );
    }

    const rutasArchivosGuardados: string[] = [];

    let movimiento: { idMovimiento: number };

    try {
      movimiento = await this.prisma.$transaction(async (tx) => {
        const empleadoActual = await tx.empleados.findFirst({
          where: {
            idEmpleado: employeeId,
            idEmpresa: companyId,
            idTenant: activeUser.idTenant,
            activo: true,
          },
          include: {
            CatPuestos: true,
          },
        });

        if (!empleadoActual) {
          throw new NotFoundException(
            `No se encontró el empleado ${employeeId} activo en esta empresa.`,
          );
        }

        const salarioActual = await tx.historialSalarios.findFirst({
          where: {
            idEmpleado: employeeId,
            actual: true,
          },
        });

        const nuevaSolicitud = await tx.movimientosInternos.create({
          data: {
            idTenant: activeUser.idTenant,
            idEmpresa: companyId,
            idEmpleado: employeeId,
            idTipoMovimiento: tipoMovimiento.idTipoMovimiento,
            solicitadoPorIdEmpleado: solicitante.idEmpleado,
            fechaEfectiva: null,
            idPuestoAnterior: empleadoActual.idPuesto,
            idPuestoNuevo: empleadoActual.idPuesto,
            idAreaAnterior: empleadoActual.CatPuestos?.idArea ?? null,
            idAreaNueva: empleadoActual.CatPuestos?.idArea ?? null,
            idJefeAnterior: empleadoActual.idJefeInmediato,
            idJefeNuevo: empleadoActual.idJefeInmediato,
            idEmpresaAnterior: empleadoActual.idEmpresa,
            idEmpresaNueva: empleadoActual.idEmpresa,
            idSiteAnterior: empleadoActual.idSite,
            idSiteNuevo: empleadoActual.idSite,
            salarioBrutoAnterior: salarioActual?.salarioBruto ?? null,
            salarioBrutoNuevo: salarioActual?.salarioBruto ?? null,
            salarioNetoAnterior: salarioActual?.salarioNeto ?? null,
            salarioNetoNuevo: salarioActual?.salarioNeto ?? null,
            idTipoMoneda: salarioActual?.idTipoMoneda ?? null,
            idPeriodicidadPago: salarioActual?.idPeriodicidadPago ?? null,
            motivo: dto.motivo,
            causaBaja: dto.causaBaja,
            estatus: 'PENDIENTE',
            pasoActual: 1,
            totalPasos: 1,
            idAprobador: null,
            fechaRespuesta: null,
            motivoRechazo: null,
            idUsuarioAutorizo: null,
            idPlanCarrera: null,
          },
        });

        await tx.detalleBajasPersonal.create({
          data: {
            idMovimiento: nuevaSolicitud.idMovimiento,
            datosBaja: (dto.bajaDatos ?? {}) as any,
            esCandidatoRecontratacion,
            comentarioRecontratacion,
          },
        });

        for (const item of metadata) {
          const archivo = archivosRecibidos[item.indice];

          const archivoGuardado = await this.mediaPathService.saveFile(
            archivo,
            {
              idTenant: activeUser.idTenant,
              subfolder: `solicitudes/movimientos-internos/bajas/${nuevaSolicitud.idMovimiento}`,
            },
          );

          rutasArchivosGuardados.push(archivoGuardado.rutaRelativa);

          await tx.archivosSolicitudes.create({
            data: {
              idTenant: activeUser.idTenant,
              idEmpresa: companyId,
              idEmpleado: employeeId,
              moduloSolicitud: 'MOVIMIENTOS_INTERNOS',
              idSolicitud: nuevaSolicitud.idMovimiento,
              nombreOriginal: archivoGuardado.nombreOriginal,
              nombreAlmacenado: archivoGuardado.nombreAlmacenado,
              rutaRelativa: archivoGuardado.rutaRelativa,
              mimeType: archivoGuardado.mimeType,
              tamanoBytes: BigInt(archivoGuardado.tamanoBytes),
              usuarioRegistro: activeUser.uuid,
            },
          });
        }

        for (const [campo, documento] of documentosGenerados) {
          if (documento.employeeId !== employeeId) {
            throw new BadRequestException(
              `El documento generado asociado al campo "${campo}" pertenece a otro empleado.`,
            );
          }

          const documentGenerated = await tx.documentosGenerados.findFirst({
            where: { id: documento.id },
          });

          if (documentGenerated) {
            await tx.archivosSolicitudes.create({
              data: {
                idTenant: activeUser.idTenant,
                idEmpresa: companyId,
                idEmpleado: employeeId,
                moduloSolicitud: 'MOVIMIENTOS_INTERNOS',
                idSolicitud: nuevaSolicitud.idMovimiento,
                nombreOriginal: `Documento generado - ${campo}`,
                nombreAlmacenado: `documento-generado-${documento.id}`,
                rutaRelativa: '',
                idDocumentoGenerado: documento.id,
                mimeType: 'application/pdf',
                tamanoBytes: BigInt(0),
                usuarioRegistro: activeUser.uuid,
              },
            });
          }
        }

        await tx.historicoMovimientos.create({
          data: {
            idUsuario: activeUser.id,
            idEmpresa: companyId,
            accion: 'SOLICITUD_MOVIMIENTO',
            tablaOrigen: 'MovimientosInternos',
            idRegistro: String(nuevaSolicitud.idMovimiento),
            descripcion:
              `${activeUser.first_name} ${activeUser.last_name} solicitó ` +
              `la baja del empleado ${employeeId}. Causa: ${dto.causaBaja}.`,
            fechaCreacion: new Date(),
          },
        });

        return nuevaSolicitud;
      });
    } catch (error) {
      await Promise.allSettled(
        rutasArchivosGuardados.map((ruta) =>
          this.mediaPathService.deleteFile(ruta),
        ),
      );

      throw error;
    }

    const resultadoAprobacion =
      await this.approvalsService.aprobarAutomaticamenteSinFlujoAprobacion(
        activeUser.idTenant,
        companyId,
        tipoMovimiento.idTipoMovimiento,
        movimiento.idMovimiento,
        'MOVIMIENTO_INTERNO',
      );

    const aprobadaAutomaticamente =
      resultadoAprobacion ===
      'Solicitud aprobada automaticamente por falta de flujo de aprobación.';

    if (aprobadaAutomaticamente) {
      await this.aplicarMovimientoAEmpleado(movimiento.idMovimiento, activeUser);
    }

    try {
      const vigente = await this.prisma.movimientosInternos.findUnique({
        where: { idMovimiento: movimiento.idMovimiento },
        select: { estatus: true, idEmpleado: true },
      });
      if (
        vigente?.estatus &&
        vigente.estatus !== 'PENDIENTE' &&
        activeUser.idTenant
      ) {
        emitirHecho(this.eventos, COMMS_EVENTO_ESTATUS, {
          origen: 'MOVIMIENTO_INTERNO',
          idTenant: activeUser.idTenant,
          idEmpresa: companyId,
          idEmpleado: vigente.idEmpleado,
          idSolicitud: movimiento.idMovimiento,
          estatus: vigente.estatus,
          solicitud: 'baja de personal',
        });
      }
    } catch {
      // La solicitud ya quedó registrada.
    }

    return {
      message: aprobadaAutomaticamente
        ? 'Solicitud de baja aprobada automáticamente y aplicada al empleado.'
        : 'Solicitud de baja registrada y enviada al flujo de aprobación.',
    };
  }

  async notifyStaffReductionDocument(
    activeUser: ActiveUserDto,
    companyId: number,
    documentId: number,
    dto: NotifyStaffReductionDocumentDto,
  ) {
    const empleado = await this.prisma.empleados.findFirst({
      where: {
        idEmpleado: dto.employeeId,
        idEmpresa: companyId,
        activo: true,
      },
      select: {
        idEmpleado: true,
        nombre: true,
        primerApellido: true,
        segundoApellido: true,
        correo: true,
        telefonoMovil: true,
        idUsuario: true,
        idEmpresa: true,
      },
    });

    if (!empleado) {
      throw new NotFoundException('El empleado no existe o no pertenece a esta empresa.');
    }

    const documento = await this.prisma.documentosGenerados.findUnique({
      where: { id: documentId },
    });

    if (!documento) {
      throw new NotFoundException('El documento generado no existe.');
    }

    // Generar token de firma si todavía no existe.
    let tokenFirma = documento.tokenFirma;

    if (!tokenFirma) {
      tokenFirma = randomUUID();

      await this.prisma.documentosGenerados.update({
        where: { id: documentId },
        data: { tokenFirma },
      });
    }

    const empresa = await this.prisma.catEmpresas.findFirst({
      where: {
        idEmpresa: companyId,
      },
      select: {
        nombre_comercial: true,
      },
    });

    const frontendUrl = this.configService.getOrThrow<string>('FRONT_URL');
    const linkFirma = `${frontendUrl}firmar/${tokenFirma}`;

    const nombreCompleto = [
      empleado.nombre,
      empleado.primerApellido,
      empleado.segundoApellido,
    ].filter(Boolean).join(' ').trim();

    const userUuid = empleado.idUsuario || `empleado-${empleado.idEmpleado}`;

    try {
      await this.notifications.notify({
        userUuid,
        notificationTypeCode: 'STAFF_REDUCTION_DOCUMENT_SIGN',
        to: empleado.correo || undefined,
        phone: empleado.telefonoMovil || undefined,
        subject: '✍️ Firma de documento pendiente',
        context: {
          nombre: nombreCompleto,
          empresa: empresa?.nombre_comercial || 'Empresa',
          linkFirma,
        },
      });

      await this.prisma.historicoMovimientos.create({
        data: {
          idUsuario: activeUser.id,
          idEmpresa: companyId,
          accion: 'UPDATE',
          tablaOrigen: 'DocumentosGenerados',
          idRegistro: String(documento.id),
          descripcion: `Documento de baja enviado para su firma por ${activeUser.first_name} ${activeUser.last_name}`,
          fechaCreacion: new Date()
        }
      })

      this.logger.log(`Notificación de firma enviada para el documento ${documentId}, empleado ${empleado.idEmpleado}.`);

      return {
        success: true,
        message: 'La notificación de firma fue enviada correctamente.',
        documentId,
        employeeId: empleado.idEmpleado,
      };
    } catch (error) {
      this.logger.error(`Error enviando notificación de firma para el documento ${documentId}: ${error instanceof Error ? error.message : String(error)}`);
      throw new BadRequestException('No se pudo enviar la notificación de firma.');
    }
  }

  async aplicarMovimientoAEmpleado(
    idMovimiento: number,
    user?: ActiveUserDto,
  ) {
    let hecho: HechoEmpleado | null = null;
    const resultado = await this.prisma.$transaction(async (tx) => {
      // 1. Recuperar la solicitud del movimiento.
      const movimiento = await tx.movimientosInternos.findUnique({
        where: { idMovimiento },
      });

      if (!movimiento) {
        throw new NotFoundException(
          `No se encontró el movimiento ${idMovimiento}.`,
        );
      }

      // 2. Recuperar al empleado.
      const empleado = await tx.empleados.findFirst({
        where: {
          idEmpleado: movimiento.idEmpleado,
          idTenant: movimiento.idTenant,
          activo: true,
        },
      });

      if (!empleado) {
        throw new NotFoundException(
          `No se encontró el empleado ${movimiento.idEmpleado} activo.`,
        );
      }

      if (movimiento.causaBaja != null) {
        const empleado = await tx.empleados.findFirst({
          where: {
            idEmpleado: movimiento.idEmpleado,
            idTenant: movimiento.idTenant,
            idEmpresa: movimiento.idEmpresa,
            activo: true,
          },
        });

        if (!empleado) {
          throw new NotFoundException(
            `No se encontró el empleado ${movimiento.idEmpleado} activo para aplicar la baja.`,
          );
        }

        const empleadoDesactivado = await tx.empleados.update({
          where: {
            idEmpleado: empleado.idEmpleado,
          },
          data: {
            activo: false,
          },
        });

        hecho = {
          tipo: 'BAJA',
          idTenant: movimiento.idTenant,
          idEmpresa: movimiento.idEmpresa,
          idEmpleado: movimiento.idEmpleado,
        };

        await tx.historicoMovimientos.create({
          data: {
            idUsuario: user?.id || 0,
            idEmpresa: movimiento.idEmpresa,
            accion: 'APLICACION_MOVIMIENTO',
            tablaOrigen: 'MovimientosInternos',
            idRegistro: String(movimiento.idMovimiento),
            descripcion:
              `Se aplicó la baja del empleado ${movimiento.idEmpleado}. ` +
              `Causa: ${movimiento.causaBaja}.`,
            fechaCreacion: new Date(),
          },
        });

        return {
          message: 'Baja aplicada correctamente al empleado.',
          data: {
            movimiento,
            empleado: empleadoDesactivado,
          },
        };
      }

      // 3. Actualizar únicamente los campos solicitados.
      const empleadoActualizado = await tx.empleados.update({
        where: {
          idEmpleado: empleado.idEmpleado,
        },
        data: {
          ...(movimiento.idPuestoNuevo != null && {
            idPuesto: movimiento.idPuestoNuevo,
          }),
          ...(movimiento.idJefeNuevo != null && {
            idJefeInmediato: movimiento.idJefeNuevo,
          }),
          ...(movimiento.idEmpresaNueva != null && {
            idEmpresa: movimiento.idEmpresaNueva,
          }),
          ...(movimiento.idSiteNuevo != null && {
            idSite: movimiento.idSiteNuevo,
          }),
        },
      });

      // 4. Actualizar el historial salarial cuando exista
      // un cambio de salario solicitado.
      const cambiaSalario = movimiento.salarioBrutoNuevo != null || movimiento.salarioNetoNuevo != null;

      if (cambiaSalario) {
        const salarioActual = await tx.historialSalarios.findFirst({
          where: {
            idEmpleado: empleado.idEmpleado,
            actual: true,
          },
        });

        const salarioBrutoNuevo =
          movimiento.salarioBrutoNuevo ??
          salarioActual?.salarioBruto;

        const salarioNetoNuevo =
          movimiento.salarioNetoNuevo ??
          salarioActual?.salarioNeto;

        const idTipoMoneda =
          movimiento.idTipoMoneda ??
          salarioActual?.idTipoMoneda;

        const idPeriodicidadPago =
          movimiento.idPeriodicidadPago ??
          salarioActual?.idPeriodicidadPago;

        // HistorialSalarios requiere ambos importes.
        if (salarioBrutoNuevo == null || salarioNetoNuevo == null) {
          throw new BadRequestException(
            'No es posible registrar el nuevo salario porque falta el salario bruto o neto.',
          );
        }

        if (idTipoMoneda == null || idPeriodicidadPago == null) {
          throw new BadRequestException(
            'No es posible registrar el nuevo salario porque falta el tipo de moneda o la periodicidad de pago.',
          );
        }

        // Desactivar el registro salarial vigente.
        if (salarioActual) {
          await tx.historialSalarios.update({
            where: {
              idHistorialSalario:
                salarioActual.idHistorialSalario,
            },
            data: {
              actual: false,
            },
          });
        }

        // Crear el nuevo registro salarial.
        await tx.historialSalarios.create({
          data: {
            idEmpleado: empleado.idEmpleado,
            idTipoMoneda: idTipoMoneda,
            idPeriodicidadPago: idPeriodicidadPago,
            salarioBruto: salarioBrutoNuevo,
            salarioNeto: salarioNetoNuevo,
            fechaInicio: movimiento.fechaEfectiva ?? new Date(),
            actual: true,
            usuarioRegistro: user ? `${user.first_name} ${user.last_name}` : null,
          },
        });
      }

      if (movimiento.idUsuarioAutorizo !== undefined) {
        // 5. Registrar la aplicación del movimiento en el histórico.
        await tx.historicoMovimientos.create({
          data: {
            idUsuario: user?.id || 0,
            idEmpresa: movimiento.idEmpresaNueva ?? movimiento.idEmpresa,
            accion: 'APLICACION_MOVIMIENTO',
            tablaOrigen: 'MovimientosInternos',
            idRegistro: String(movimiento.idMovimiento),
            descripcion:
              `Se aplicó el movimiento ${movimiento.idMovimiento} ` +
              `al empleado ${movimiento.idEmpleado}.`,
            fechaCreacion: new Date(),
          },
        });
      }

      if (
        movimiento.idPuestoNuevo != null ||
        movimiento.idJefeNuevo != null ||
        movimiento.idEmpresaNueva != null ||
        movimiento.idSiteNuevo != null
      ) {
        hecho = {
          tipo: 'MOVIMIENTO',
          idTenant: movimiento.idTenant,
          idEmpresa: movimiento.idEmpresaNueva ?? movimiento.idEmpresa,
          idEmpleado: movimiento.idEmpleado,
        };
      }

      return {
        message: 'Movimiento aplicado correctamente al empleado.',
        data: {
          movimiento,
          empleado: empleadoActualizado,
        },
      };
    });
    if (hecho) emitirHecho(this.eventos, COMMS_EVENTO_EMPLEADO, hecho);
    const movimiento = resultado.data.movimiento;
    if (movimiento.idPlanCarrera != null) {
      await emitirHechoCarrera(this.eventos, {
        tipo: 'APLICADO',
        idEmpresa: movimiento.idEmpresa,
        idPlanCarrera: movimiento.idPlanCarrera,
        idMovimiento: movimiento.idMovimiento,
        idUsuario: user?.id,
        fechaEfectiva: movimiento.fechaEfectiva,
      });
    }
    return resultado;
  }

  // ----------------------------------------------------------
  // Helpers 
  // ----------------------------------------------------------

  private async construirFlujoMovimientoInterno(
    activeUser: ActiveUserDto,
    companyId: number,
    solicitud: {
      idMovimiento: number;
      idTenant: number;
      idEmpresa: number;
      idTipoMovimiento: number;
      estatus: string;
      pasoActual: number | null;
      motivo: string | null;
      fechaRespuesta: Date | null;
      motivoRechazo: string | null;
    },
    request: any,
  ) {
    // 1. Consultar los pasos de aprobación configurados.
    const flujoConfigurado =
      await this.prisma.configuracionFlujoPaso.findMany({
        where: {
          idTenant: activeUser.idTenant,
          idEmpresa: companyId,
          idTipoMovimiento: solicitud.idTipoMovimiento,
          activo: true,
        },
        orderBy: {
          paso: 'asc',
        },
        select: {
          idConfiguracionPaso: true,
          paso: true,
          codigoTipoSolicitud: true,
          idModuloFlujo: true,
          tipoAprobador: true,
          nivelJerarquia: true,
          autoAprobarSiSolicitante: true,
          idRolAprobador: true,
          modoAsignacionRol: true,
          idUsuarioFijoRol: true,
        },
      });

    // 2. Consultar los pasos ejecutados.
    const pasosEjecutados =
      await this.prisma.pasosAprobacionMovimientoInterno.findMany({
        where: {
          idMovimiento: solicitud.idMovimiento,
        },
        orderBy: {
          paso: 'asc',
        },
        select: {
          idPasoAprobacion: true,
          idMovimiento: true,
          paso: true,
          tipoAprobador: true,
          idRolAprobador: true,
          estatus: true,
          idUsuarioAprobador: true,
          idEmpleadoAprobador: true,
          comentarios: true,
          fechaRespuesta: true,
        },
      });

    // 3. Buscar los usuarios que respondieron.
    const usuariosIds = [
      ...new Set(
        pasosEjecutados
          .map((paso) => paso.idUsuarioAprobador)
          .filter(
            (id): id is string => Boolean(id),
          ),
      ),
    ];

    const usuarios = usuariosIds.length
      ? await this.prisma.auth_user.findMany({
        where: {
          idTenant: activeUser.idTenant,
          uuid: {
            in: usuariosIds,
          },
        },
        select: {
          uuid: true,
          first_name: true,
          last_name: true,
          username: true,
        },
      })
      : [];

    const usuariosMap = new Map(
      usuarios.map((usuario) => [
        usuario.uuid,
        `${usuario.first_name ?? ''} ${usuario.last_name ?? ''
          }`.trim() || usuario.username,
      ]),
    );

    // 4. Resolver los roles.
    const rolesIds = [
      ...new Set(
        [
          ...flujoConfigurado.map(
            (paso) => paso.idRolAprobador,
          ),
          ...pasosEjecutados.map(
            (paso) => paso.idRolAprobador,
          ),
        ].filter(
          (id): id is number => id !== null,
        ),
      ),
    ];

    const roles = rolesIds.length
      ? await this.prisma.catRoles.findMany({
        where: {
          idTenant: activeUser.idTenant,
          idRol: {
            in: rolesIds,
          },
        },
        select: {
          idRol: true,
          descripcion: true,
        },
      })
      : [];

    const rolesMap = new Map(
      roles.map((rol) => [
        rol.idRol,
        rol.descripcion,
      ]),
    );

    // 5. Asociar pasos ejecutados con configuración.
    const pasosMap = new Map(
      pasosEjecutados.map((paso) => [
        paso.paso,
        paso,
      ]),
    );

    let pasos;

    if (flujoConfigurado.length > 0) {
      // Existe flujo configurado.
      pasos = flujoConfigurado.map((config) => {
        const ejecutado = pasosMap.get(config.paso);

        return {
          paso: config.paso,
          estatus: ejecutado?.estatus ?? 'PENDIENTE',
          tipoAprobador: config.tipoAprobador,
          nivelJerarquia: config.nivelJerarquia,
          idRolAprobador: config.idRolAprobador,
          nombreRolAprobador:
            config.idRolAprobador
              ? rolesMap.get(
                config.idRolAprobador,
              ) ?? null
              : null,
          modoAsignacionRol: config.modoAsignacionRol,
          idUsuarioFijoRol: config.idUsuarioFijoRol,
          idPasoAprobacion: ejecutado?.idPasoAprobacion ?? null,
          idUsuarioAprobador: ejecutado?.idUsuarioAprobador ?? null,
          idEmpleadoAprobador: ejecutado?.idEmpleadoAprobador ?? null,
          nombreUsuarioAprobador:
            ejecutado?.idUsuarioAprobador
              ? usuariosMap.get(
                ejecutado.idUsuarioAprobador,
              ) ?? null
              : null,
          comentarios: ejecutado?.comentarios ?? null,
          fechaRespuesta: ejecutado?.fechaRespuesta ?? null,
        };
      });
    } else if (pasosEjecutados.length > 0) {
      // No hay flujo configurado, pero sí historial.
      pasos = pasosEjecutados.map(
        (ejecutado) => ({
          paso: ejecutado.paso,
          estatus: ejecutado.estatus,
          tipoAprobador: ejecutado.tipoAprobador,
          nivelJerarquia: null,
          idRolAprobador: ejecutado.idRolAprobador,
          nombreRolAprobador:
            ejecutado.idRolAprobador
              ? rolesMap.get(
                ejecutado.idRolAprobador,
              ) ?? null
              : null,
          modoAsignacionRol: null,
          idUsuarioFijoRol: null,
          idPasoAprobacion: ejecutado.idPasoAprobacion,
          idUsuarioAprobador: ejecutado.idUsuarioAprobador,
          idEmpleadoAprobador: ejecutado.idEmpleadoAprobador,
          nombreUsuarioAprobador:
            ejecutado.idUsuarioAprobador
              ? usuariosMap.get(
                ejecutado.idUsuarioAprobador,
              ) ?? null
              : null,
          comentarios:
            ejecutado.comentarios ??
            'Solicitud aprobada automáticamente por falta de flujo de aprobación.',
          fechaRespuesta: ejecutado.fechaRespuesta,
        }),
      );

    } else {
      // No existe configuración ni historial.
      pasos = [
        {
          paso: solicitud.pasoActual ?? request.pasoActual ?? 1,
          estatus: solicitud.estatus,
          tipoAprobador: 'AUTOMATICO',
          nivelJerarquia: null,
          idRolAprobador: null,
          nombreRolAprobador: null,
          modoAsignacionRol: null,
          idUsuarioFijoRol: null,
          idPasoAprobacion: null,
          idUsuarioAprobador: null,
          idEmpleadoAprobador: null,
          nombreUsuarioAprobador: null,
          comentarios:
            solicitud.motivo ??
            solicitud.motivoRechazo ??
            'Solicitud aprobada automáticamente por falta de flujo de aprobación.',
          fechaRespuesta: solicitud.fechaRespuesta,
        },
      ];
    }

    const pasoActual = pasos.find(
      (paso) =>
        paso.estatus === 'PENDIENTE' &&
        paso.paso ===
        (solicitud.pasoActual ??
          request.pasoActual),
    );

    return {
      pasoActual:
        pasoActual?.paso ??
        solicitud.pasoActual ??
        request.pasoActual ??
        null,
      totalPasos: pasos.length,
      pasos,
      tieneFlujoConfigurado: flujoConfigurado.length > 0,
      aprobacionAutomatica: flujoConfigurado.length === 0,
    };
  }

  async obtenerDetalleMovimientoAutorizado(
    activeUser: ActiveUserDto,
    companyId: number,
    request: any,
    soloPendientes: boolean = false,
  ) {
    if (request.origenModulo !== 'MOVIMIENTO_INTERNO') {
      throw new BadRequestException('El módulo de la solicitud no es válido.');
    }

    const movimiento = await this.prisma.movimientosInternos.findFirst({
      where: {
        idMovimiento: request.idOrigen,
        idTenant: activeUser.idTenant,
        idEmpresa: companyId,
        idTipoMovimiento: request.idTipoMovimiento,
      },
      include: {
        Empleados: {
          select: {
            idEmpleado: true,
            nombre: true,
            primerApellido: true,
            segundoApellido: true,
            idJefeInmediato: true,
            idPuesto: true,
            idSite: true,
          },
        },
        Empleados_MovimientosInternos_solicitadoPorIdEmpleadoToEmpleados: {
          select: {
            idEmpleado: true,
            nombre: true,
            primerApellido: true,
            segundoApellido: true,
          },
        },
        CatTipoMovimiento: true,
        DetalleBajasPersonal: {
          select: {
            idDetalleBaja: true,
            idMovimiento: true,
            datosBaja: true,
            esCandidatoRecontratacion: true,
            comentarioRecontratacion: true,
            fechaRegistro: true,
          },
        },
      },
    });

    if (!movimiento) {
      throw new NotFoundException(
        'El movimiento interno no existe o no tienes permiso para consultarlo.',
      );
    }

    if (soloPendientes && movimiento.estatus !== 'PENDIENTE') {
      throw new BadRequestException(
        'Este movimiento interno ya no se encuentra pendiente de aprobación.',
      );
    }

    // Consultar información completa de los Sites (anterior y nuevo)
    const siteIds = Array.from(
      new Set(
        [
          movimiento.idSiteAnterior,
          movimiento.idSiteNuevo,
          movimiento.Empleados?.idSite,
        ].filter((id): id is number => typeof id === 'number' && id > 0),
      ),
    );

    const sites = siteIds.length
      ? await this.prisma.catSites.findMany({
        where: {
          idSite: { in: siteIds },
        },
      })
      : [];

    const sitesMap = new Map<number, any>(
      sites.map((s: any) => [s.idSite, s]),
    );

    const siteAnterior =
      movimiento.idSiteAnterior != null
        ? this.formatearSite(sitesMap.get(movimiento.idSiteAnterior))
        : null;

    const siteNuevo =
      movimiento.idSiteNuevo != null
        ? this.formatearSite(sitesMap.get(movimiento.idSiteNuevo))
        : null;

    const siteActualEmpleado =
      movimiento.Empleados?.idSite != null
        ? this.formatearSite(sitesMap.get(movimiento.Empleados.idSite))
        : null;

    const archivos = await this.prisma.archivosSolicitudes.findMany({
      where: {
        idTenant: activeUser.idTenant,
        idEmpresa: companyId,
        idEmpleado: movimiento.idEmpleado,
        moduloSolicitud: 'MOVIMIENTOS_INTERNOS',
        idSolicitud: movimiento.idMovimiento,
      },
      select: {
        idArchivoSolicitud: true,
        idEmpleado: true,
        moduloSolicitud: true,
        idSolicitud: true,
        nombreOriginal: true,
        nombreAlmacenado: true,
        rutaRelativa: true,
        idDocumentoGenerado: true,
        mimeType: true,
        tamanoBytes: true,
        usuarioRegistro: true,
        fechaRegistro: true,
      },
      orderBy: {
        fechaRegistro: 'asc',
      },
    });

    const archivosConRuta = await Promise.all(
      archivos.map(async (archivo) => {
        let rutaRelativa = archivo.rutaRelativa;

        if (!rutaRelativa && archivo.idDocumentoGenerado) {
          const documentoGenerado =
            await this.prisma.documentosGenerados.findFirst({
              where: {
                id: archivo.idDocumentoGenerado,
              },
              select: {
                archivoGenerado: true,
              },
            });

          rutaRelativa = documentoGenerado?.archivoGenerado ?? null;
        }

        return {
          ...archivo,
          rutaRelativa,
        };
      }),
    );

    const empleado = movimiento.Empleados;
    const nombreCompleto = [
      empleado?.nombre,
      empleado?.primerApellido,
      empleado?.segundoApellido,
    ]
      .filter(Boolean)
      .join(' ');
    const solicitante =
      movimiento.Empleados_MovimientosInternos_solicitadoPorIdEmpleadoToEmpleados;
    const solicitanteNombreCompleto = [
      solicitante?.nombre,
      solicitante?.primerApellido,
      solicitante?.segundoApellido,
    ]
      .filter(Boolean)
      .join(' ');

    const flujo = await this.construirFlujoMovimientoInterno(
      activeUser,
      companyId,
      movimiento,
      request,
    );

    const detalleBajaRaw = movimiento.DetalleBajasPersonal;

    return {
      solicitud: {
        idOrigen: movimiento.idMovimiento,
        tipo: 'MOVIMIENTO_INTERNO',
        idEmpleado: empleado?.idEmpleado ?? movimiento.idEmpleado,
        empleadoNombreCompleto: nombreCompleto || 'Sin empleado',
        empleadoIniciales: obtenerIniciales(
          empleado?.nombre ?? '',
          empleado?.primerApellido ?? '',
        ),
        tipoMovimientoNombre: movimiento.CatTipoMovimiento?.nombre ?? 'Movimiento interno',
        codigoTipoSolicitud: movimiento.CatTipoMovimiento?.codigo ?? 'MOVIMIENTO_INTERNO',
        estatus: movimiento.estatus,
        fechaRegistro: movimiento.fechaRegistro,
        fechaRespuesta: movimiento.fechaRespuesta,
        comentarios: movimiento.motivo ?? null,
        motivoRechazo: movimiento.motivoRechazo ?? null,
        solicitadoPorIdEmpleado: movimiento.solicitadoPorIdEmpleado,
        solicitanteNombreCompleto: solicitanteNombreCompleto || null,
        solicitante: solicitante
          ? {
            idEmpleado: solicitante.idEmpleado,
            nombre: solicitante.nombre,
            primerApellido: solicitante.primerApellido,
            segundoApellido: solicitante.segundoApellido,
          }
          : null,
        siteActual: siteActualEmpleado,
        movimientoInterno: {
          idMovimiento: movimiento.idMovimiento,
          idTipoMovimiento: movimiento.idTipoMovimiento,
          fechaEfectiva: movimiento.fechaEfectiva,
          idPuestoAnterior: movimiento.idPuestoAnterior,
          idPuestoNuevo: movimiento.idPuestoNuevo,
          idAreaAnterior: movimiento.idAreaAnterior,
          idAreaNueva: movimiento.idAreaNueva,
          idJefeAnterior: movimiento.idJefeAnterior,
          idJefeNuevo: movimiento.idJefeNuevo,
          idEmpresaAnterior: movimiento.idEmpresaAnterior,
          idEmpresaNueva: movimiento.idEmpresaNueva,
          idSiteAnterior: movimiento.idSiteAnterior,
          idSiteNuevo: movimiento.idSiteNuevo,
          siteAnterior,
          siteNuevo,
          salarioBrutoAnterior: movimiento.salarioBrutoAnterior,
          salarioBrutoNuevo: movimiento.salarioBrutoNuevo,
          salarioNetoAnterior: movimiento.salarioNetoAnterior,
          salarioNetoNuevo: movimiento.salarioNetoNuevo,
          idTipoMoneda: movimiento.idTipoMoneda,
          idPeriodicidadPago: movimiento.idPeriodicidadPago,
          motivo: movimiento.motivo,
          causaBaja: movimiento.causaBaja,
          esCandidatoRecontratacion: detalleBajaRaw?.esCandidatoRecontratacion ?? null,
          comentarioRecontratacion: detalleBajaRaw?.comentarioRecontratacion ?? null,
          solicitadoPorIdEmpleado: movimiento.solicitadoPorIdEmpleado,
          solicitanteNombreCompleto: solicitanteNombreCompleto || null,
          detalleBaja: detalleBajaRaw
            ? {
              idDetalleBaja: detalleBajaRaw.idDetalleBaja,
              idMovimiento: detalleBajaRaw.idMovimiento,
              datosBaja: detalleBajaRaw.datosBaja,
              esCandidatoRecontratacion: detalleBajaRaw.esCandidatoRecontratacion ?? null,
              comentarioRecontratacion: detalleBajaRaw.comentarioRecontratacion ?? null,
              fechaRegistro: detalleBajaRaw.fechaRegistro,
            }
            : null,
          archivos: archivosConRuta.map((archivo) => ({
            idArchivoSolicitud: archivo.idArchivoSolicitud,
            idEmpleado: archivo.idEmpleado,
            moduloSolicitud: archivo.moduloSolicitud,
            idSolicitud: archivo.idSolicitud,
            nombreOriginal: archivo.nombreOriginal,
            nombreAlmacenado: archivo.nombreAlmacenado,
            rutaRelativa: archivo.rutaRelativa,
            mimeType: archivo.mimeType,
            tamanoBytes: archivo.tamanoBytes.toString(),
            usuarioRegistro: archivo.usuarioRegistro,
            fechaRegistro: archivo.fechaRegistro,
          })),
        },
      },

      flujo,
    };
  }

  private formatearSite(site: any | null | undefined) {
    if (!site) return null;

    const lineaCalle = [
      site.Calle,
      site.NoExterior ? `#${site.NoExterior}` : null,
      site.NoInterior ? `Int. ${site.NoInterior}` : null,
    ]
      .filter(Boolean)
      .join(' ');

    const lineaUbicacion = [
      site.Colonia ? `Col. ${site.Colonia}` : null,
      site.MunicipioDelegacion,
      site.Estado,
      site.CodigoPostal ? `C.P. ${site.CodigoPostal}` : null,
      site.Pais,
    ]
      .filter(Boolean)
      .join(', ');

    const direccionCompleta =
      [lineaCalle, lineaUbicacion].filter(Boolean).join(', ') || null;

    return {
      idSite: site.idSite,
      nombre: site.Descripcion ?? null,
      descripcion: site.Descripcion ?? null,
      esPrincipal: Boolean(site.EsPrincipal),
      calle: site.Calle ?? null,
      noExterior: site.NoExterior ?? null,
      noInterior: site.NoInterior ?? null,
      colonia: site.Colonia ?? null,
      municipioDelegacion: site.MunicipioDelegacion ?? null,
      estado: site.Estado ?? null,
      codigoPostal: site.CodigoPostal ?? null,
      pais: site.Pais ?? null,
      latitud: site.Latitud != null ? Number(site.Latitud) : null,
      longitud: site.Longitud != null ? Number(site.Longitud) : null,
      zonaFronteriza: Boolean(site.ZonaFronteriza),
      tipoAsistencia: site.TipoAsistencia ?? null,
      zonaHoraria: site.zonaHoraria ?? null,
      direccionCompleta,
    };
  }

  private normalizarNombreArchivo(nombre: string): string {
    const normalizado = nombre.normalize('NFC');

    // Detecta mojibake típico de UTF-8 interpretado como Latin-1
    if (/[ÃÂÌÐÑ]/.test(normalizado)) {
      return Buffer.from(normalizado, 'latin1')
        .toString('utf8')
        .normalize('NFC');
    }

    return normalizado;
  }

  async exportMovements(
    activeUser: ActiveUserDto,
    companyId: number,
    filters: ExportInternalMovementsFilters,
  ): Promise<Buffer> {
    if (!activeUser.idTenant) {
      throw new BadRequestException('El usuario no tiene un tenant asignado.');
    }

    const andConditions: Prisma.MovimientosInternosWhereInput[] = [
      {
        idTenant: activeUser.idTenant,
        idEmpresa: companyId,
      },
    ];

    const estatusNormalizado = filters.estatus?.trim().toUpperCase();
    if (
      estatusNormalizado &&
      ['PENDIENTE', 'APROBADA', 'RECHAZADA', 'CANCELADA'].includes(estatusNormalizado)
    ) {
      andConditions.push({ estatus: estatusNormalizado as any });
    }

    if (filters.tipoMovimientoId && Number.isFinite(filters.tipoMovimientoId)) {
      andConditions.push({ idTipoMovimiento: filters.tipoMovimientoId });
    }

    const empleadoWhere: Prisma.EmpleadosWhereInput = {};
    let tieneFiltroEmpleado = false;

    if (filters.siteId && Number.isFinite(filters.siteId)) {
      empleadoWhere.idSite = filters.siteId;
      tieneFiltroEmpleado = true;
    }

    if (filters.positionId && Number.isFinite(filters.positionId)) {
      empleadoWhere.idPuesto = filters.positionId;
      tieneFiltroEmpleado = true;
    }

    if (filters.areaId && Number.isFinite(filters.areaId)) {
      empleadoWhere.CatPuestos = { idArea: filters.areaId };
      tieneFiltroEmpleado = true;
    }

    if (tieneFiltroEmpleado) {
      andConditions.push({ Empleados: empleadoWhere });
    }

    const esFecha = (f?: string) => !!f && /^\d{4}-\d{2}-\d{2}$/.test(f);
    if (esFecha(filters.fechaDesde) || esFecha(filters.fechaHasta)) {
      andConditions.push({
        fechaRegistro: {
          ...(esFecha(filters.fechaDesde) && {
            gte: new Date(`${filters.fechaDesde}T00:00:00.000Z`),
          }),
          ...(esFecha(filters.fechaHasta) && {
            lte: new Date(`${filters.fechaHasta}T23:59:59.999Z`),
          }),
        },
      });
    }

    if (filters.search?.trim()) {
      const term = filters.search.trim();
      andConditions.push({
        OR: [
          { motivo: { contains: term } },
          { causaBaja: { contains: term } },
          {
            Empleados: {
              OR: [
                { numeroEmpleado: { contains: term } },
                { nombre: { contains: term } },
                { primerApellido: { contains: term } },
                { segundoApellido: { contains: term } },
                { correo: { contains: term } },
              ],
            },
          },
          {
            CatTipoMovimiento: {
              nombre: { contains: term },
            },
          },
        ],
      });
    }

    const movimientos = await this.prisma.movimientosInternos.findMany({
      where: { AND: andConditions },
      orderBy: { fechaRegistro: 'desc' },
      include: {
        Empleados: {
          select: {
            numeroEmpleado: true,
            nombre: true,
            primerApellido: true,
            segundoApellido: true,
            telefonoMovil: true,
            telefonoLocal: true,
            correo: true,
          },
        },
        CatTipoMovimiento: {
          select: {
            nombre: true,
          },
        },
        DetalleBajasPersonal: {
          select: {
            esCandidatoRecontratacion: true,
            comentarioRecontratacion: true,
          },
        },
      },
    });

    // Resolver nombres de puestos, áreas y ubicaciones (sites) anteriores/nuevos
    const puestoIds = new Set<number>();
    const areaIds = new Set<number>();
    const siteIds = new Set<number>();

    for (const m of movimientos) {
      if (m.idPuestoAnterior) puestoIds.add(m.idPuestoAnterior);
      if (m.idPuestoNuevo) puestoIds.add(m.idPuestoNuevo);
      if (m.idAreaAnterior) areaIds.add(m.idAreaAnterior);
      if (m.idAreaNueva) areaIds.add(m.idAreaNueva);
      if (m.idSiteAnterior) siteIds.add(m.idSiteAnterior);
      if (m.idSiteNuevo) siteIds.add(m.idSiteNuevo);
    }

    const [puestos, areas, sites] = await Promise.all([
      puestoIds.size > 0
        ? this.prisma.catPuestos.findMany({
          where: { idPuesto: { in: Array.from(puestoIds) } },
          select: { idPuesto: true, NombrePuesto: true },
        })
        : Promise.resolve([] as Array<{ idPuesto: number; NombrePuesto: string }>),
      areaIds.size > 0
        ? this.prisma.catAreas.findMany({
          where: { idArea: { in: Array.from(areaIds) } },
          select: { idArea: true, Descripcion: true },
        })
        : Promise.resolve([] as Array<{ idArea: number; Descripcion: string }>),
      siteIds.size > 0
        ? this.prisma.catSites.findMany({
          where: { idSite: { in: Array.from(siteIds) } },
          select: { idSite: true, Descripcion: true },
        })
        : Promise.resolve([] as Array<{ idSite: number; Descripcion: string | null }>),
    ]);

    const mapaPuestos = new Map<number, string>();
    for (const p of puestos) {
      mapaPuestos.set(p.idPuesto, p.NombrePuesto);
    }

    const mapaAreas = new Map<number, string>();
    for (const a of areas) {
      mapaAreas.set(a.idArea, a.Descripcion);
    }

    const mapaSites = new Map<number, string>();
    for (const s of sites) {
      mapaSites.set(s.idSite, s.Descripcion ?? '');
    }

    type MovimientoRow = (typeof movimientos)[number];

    const formatFecha = (fecha: Date | string | null | undefined) => {
      if (!fecha) return '';
      const d = fecha instanceof Date ? fecha : new Date(fecha);
      if (Number.isNaN(d.getTime())) return '';
      const [anio, mes, dia] = d.toISOString().split('T')[0].split('-');
      return `${dia}/${mes}/${anio}`;
    };

    const toNumber = (
      val: Prisma.Decimal | number | string | null | undefined,
    ): number | null => {
      if (val === null || val === undefined) return null;
      const num = Number(val);
      return Number.isFinite(num) ? num : null;
    };

    const formatDiff = (anterior: number | null, nuevo: number | null) => {
      if (anterior === null && nuevo === null) return '';
      const diff = (nuevo ?? 0) - (anterior ?? 0);
      return diff.toFixed(2);
    };

    const getDetalleBaja = (m: MovimientoRow) =>
      Array.isArray(m.DetalleBajasPersonal)
        ? m.DetalleBajasPersonal[0]
        : m.DetalleBajasPersonal;

    const columns: ExcelColumn<MovimientoRow>[] = [
      {
        header: 'No. Empleado',
        key: 'numeroEmpleado',
        width: 16,
        value: (m) => m.Empleados?.numeroEmpleado ?? '',
      },
      {
        header: 'Nombre Completo',
        key: 'nombreCompleto',
        width: 32,
        value: (m) =>
          [m.Empleados?.nombre, m.Empleados?.primerApellido, m.Empleados?.segundoApellido]
            .filter(Boolean)
            .join(' ')
            .trim(),
      },
      {
        header: 'Teléfono',
        key: 'telefono',
        width: 18,
        value: (m) => m.Empleados?.telefonoMovil || m.Empleados?.telefonoLocal || '',
      },
      {
        header: 'Correo Electrónico',
        key: 'correo',
        width: 30,
        value: (m) => m.Empleados?.correo ?? '',
      },
      {
        header: 'Tipo de Movimiento',
        key: 'tipoMovimiento',
        width: 24,
        value: (m) => m.CatTipoMovimiento?.nombre ?? '',
      },
      {
        header: 'Estatus',
        key: 'estatus',
        width: 15,
        value: (m) => m.estatus,
      },
      {
        header: 'Motivo',
        key: 'motivo',
        width: 36,
        value: (m) => m.motivo ?? '',
      },
      {
        header: 'Causa de Baja',
        key: 'causaBaja',
        width: 30,
        value: (m) => m.causaBaja ?? '',
      },
      {
        header: 'Puesto Anterior',
        key: 'puestoAnterior',
        width: 26,
        value: (m) => (m.idPuestoAnterior ? mapaPuestos.get(m.idPuestoAnterior) ?? '' : ''),
      },
      {
        header: 'Nuevo Puesto',
        key: 'puestoNuevo',
        width: 26,
        value: (m) => (m.idPuestoNuevo ? mapaPuestos.get(m.idPuestoNuevo) ?? '' : ''),
      },
      {
        header: 'Área Anterior',
        key: 'areaAnterior',
        width: 24,
        value: (m) => (m.idAreaAnterior ? mapaAreas.get(m.idAreaAnterior) ?? '' : ''),
      },
      {
        header: 'Nueva Área',
        key: 'areaNueva',
        width: 24,
        value: (m) => (m.idAreaNueva ? mapaAreas.get(m.idAreaNueva) ?? '' : ''),
      },
      {
        header: 'Ubicación Anterior',
        key: 'ubicacionAnterior',
        width: 26,
        value: (m) => (m.idSiteAnterior ? mapaSites.get(m.idSiteAnterior) ?? '' : ''),
      },
      {
        header: 'Nueva Ubicación',
        key: 'ubicacionNueva',
        width: 26,
        value: (m) => (m.idSiteNuevo ? mapaSites.get(m.idSiteNuevo) ?? '' : ''),
      },
      {
        header: 'Salario Bruto Anterior',
        key: 'salarioBrutoAnterior',
        width: 20,
        value: (m) => {
          const v = toNumber(m.salarioBrutoAnterior);
          return v === null ? '' : v.toFixed(2);
        },
      },
      {
        header: 'Salario Bruto Nuevo',
        key: 'salarioBrutoNuevo',
        width: 20,
        value: (m) => {
          const v = toNumber(m.salarioBrutoNuevo);
          return v === null ? '' : v.toFixed(2);
        },
      },
      {
        header: 'Diferencia Salario Bruto',
        key: 'diferenciaBruto',
        width: 22,
        value: (m) =>
          formatDiff(toNumber(m.salarioBrutoAnterior), toNumber(m.salarioBrutoNuevo)),
      },
      {
        header: 'Salario Neto Anterior',
        key: 'salarioNetoAnterior',
        width: 20,
        value: (m) => {
          const v = toNumber(m.salarioNetoAnterior);
          return v === null ? '' : v.toFixed(2);
        },
      },
      {
        header: 'Salario Neto Nuevo',
        key: 'salarioNetoNuevo',
        width: 20,
        value: (m) => {
          const v = toNumber(m.salarioNetoNuevo);
          return v === null ? '' : v.toFixed(2);
        },
      },
      {
        header: 'Diferencia Salario Neto',
        key: 'diferenciaNeto',
        width: 22,
        value: (m) =>
          formatDiff(toNumber(m.salarioNetoAnterior), toNumber(m.salarioNetoNuevo)),
      },
      {
        header: 'Candidato a Recontratación',
        key: 'esCandidatoRecontratacion',
        width: 24,
        value: (m) => {
          const detalle = getDetalleBaja(m);
          if (
            detalle?.esCandidatoRecontratacion === null ||
            detalle?.esCandidatoRecontratacion === undefined
          ) {
            return '';
          }
          return detalle.esCandidatoRecontratacion ? 'Sí' : 'No';
        },
      },
      {
        header: 'Comentario Recontratación',
        key: 'comentarioRecontratacion',
        width: 34,
        value: (m) => getDetalleBaja(m)?.comentarioRecontratacion ?? '',
      },
      {
        header: 'Fecha de Movimiento',
        key: 'fechaMovimiento',
        width: 20,
        value: (m) => formatFecha(m.fechaEfectiva ?? m.fechaRegistro),
      },
      {
        header: 'Fecha de Registro',
        key: 'fechaRegistro',
        width: 20,
        value: (m) => formatFecha(m.fechaRegistro),
      },
    ];

    return this.excelExportService.generate({
      sheetName: 'Movimientos Internos',
      columns,
      rows: movimientos,
    });
  }

}
