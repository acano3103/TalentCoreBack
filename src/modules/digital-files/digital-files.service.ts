import { Inject, Injectable, ForbiddenException, NotFoundException, UnauthorizedException, InternalServerErrorException, BadRequestException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { COMMS_EVENTO_DOCUMENTO, COMMS_EVENTO_EMPLEADO, emitirHecho } from 'src/common/events/comms-hechos';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { ActiveUserDto } from '../auth/dto/active-user.dto';
import { DigitalFilesQueries } from './queries/digital-files.queries';
import * as path from 'path';
import * as fs from 'fs-extra';
import { DocumentoAceptado, DocumentoRechazado } from './interfaces/digital-files.interface';
import { NubariumService } from './services/nubarium.service';
import { esCurpValida, normalizarCurp } from 'src/common/utils/curp.util';
import { NotificationDispatcher } from 'src/modules/notifications/notification.dispatcher';
import { Cron } from '@nestjs/schedule';
import { generateEmployeeAndLink } from '../postulations/services/credentials.service';
import JSZip = require('jszip');
import { MediaPathService } from 'src/common/services/media-path.service';
import * as ExcelJS from 'exceljs';
import { EmployeesService } from '../employees/employees.service';
import { DigitalFilesConfigService } from '../config/digital-files-config/digital-files-config.service';
import { ProcessReEntryDto } from './dto/process-re-entry.dto';

@Injectable()
export class DigitalFilesService {
  private readonly logger = new Logger(DigitalFilesService.name);
  private readonly mediaRoot: string;

  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly nubariumService: NubariumService,
    private readonly configService: ConfigService,
    private readonly notifications: NotificationDispatcher,
    private readonly mediaPathService: MediaPathService,
    private readonly employeeService: EmployeesService,
    private readonly digitalFilesConfigService: DigitalFilesConfigService,
    @Optional() @Inject(EventEmitter2) private readonly eventos?: EventEmitter2,
  ) {
    this.mediaRoot = this.configService.get<string>('MEDIA_ROOT_PATH')!;
  }

  async listExpedientes(
    companyId: number,
    page: number,
    limit: number,
    search: string,
    user: ActiveUserDto,
    filters?: { siteId?: number; positionId?: number; areaId?: number },
  ) {
    if (!user.idTenant) {
      throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
    }

    const siteId = filters?.siteId;
    const positionId = filters?.positionId;
    const areaId = filters?.areaId;

    const where: any = {
      idEmpresa: companyId,
      idTenant: user.idTenant,
      activo: true,
      ...(siteId ? { idSite: siteId } : {}),
      ...(positionId ? { idPuesto: positionId } : {}),
      ...(areaId ? { CatPuestos: { is: { idArea: areaId } } } : {}),
      ...(search
        ? {
          OR: [
            { nombre: { contains: search } },
            { primerApellido: { contains: search } },
            { segundoApellido: { contains: search } },
            { curp: { contains: search } },
            { numeroEmpleado: { contains: search } },
          ],
        }
        : {}),
    };

    const [empleados, total] = await Promise.all([
      this.prisma.empleados.findMany({
        where,
        include: {
          CatPuestos: {
            select: {
              NombrePuesto: true,
              idArea: true,
            },
          },
        },
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { nombre: 'asc' },
      }),
      this.prisma.empleados.count({ where }),
    ]);

    const idsEmpleado = empleados.map((e) => e.idEmpleado);

    if (idsEmpleado.length === 0) {
      return {
        data: [],
        total,
        currentPage: page,
        totalPages: Math.ceil(total / limit) || 1,
      };
    }

    const idsSite = [
      ...new Set(
        empleados
          .map((e) => e.idSite)
          .filter((id): id is number => id !== null && id !== undefined),
      ),
    ];

    // Obtener en lote expedientes, puestos de empleados y documentos subidos
    const [
      expedientes,
      documentosEmpleados,
      documentosPuestoList,
      documentosAdicionalesList,
    ] = await Promise.all([
      this.prisma.expedientes.findMany({
        where: { idEmpleado: { in: idsEmpleado }, idTenant: user.idTenant },
      }),
      this.prisma.documentosEmpleado.findMany({
        where: { idEmpleado: { in: idsEmpleado }, idTenant: user.idTenant },
        select: { idEmpleado: true, IdDocumento: true },
      }),
      // Obtener los documentos requeridos por los puestos de estos empleados
      this.prisma.documentosPuesto.findMany({
        where: {
          idPuesto: {
            in: empleados
              .map((e) => e.idPuesto)
              .filter((id): id is number => id !== null),
          },
        },
        select: { idPuesto: true, idDocumento: true },
      }),
      // Obtener documentos adicionales específicos de estos empleados usando raw query similar a getDocumentsByPosition
      this.prisma
        .$queryRaw<{ idEmpleado: number; idDocumento: number }[]>`
      SELECT idEmpleado, idDocumento FROM DocumentosAdicionalesEmpleado WHERE idEmpleado IN (${idsEmpleado.join(',')});
    `
        .catch(() => [] as { idEmpleado: number; idDocumento: number }[]), // Fallback seguro por si la tabla cambia
    ]);

    // Consultar sites en lote por separado con tipado explícito para evitar que quede como never[]/any[]
    const sitesList: Array<{ idSite: number; Descripcion: string | null }> =
      idsSite.length > 0
        ? await this.prisma.catSites.findMany({
          where: {
            idSite: { in: idsSite },
            idTenant: user.idTenant,
            Activo: true,
          },
          select: { idSite: true, Descripcion: true },
        })
        : [];

    type ExpedienteItem = (typeof expedientes)[number];
    const expedienteMap = new Map<number, ExpedienteItem>(
      expedientes
        .filter((e): e is ExpedienteItem & { idEmpleado: number } => e.idEmpleado !== null)
        .map((e) => [e.idEmpleado, e]),
    );
    const siteMap = new Map<number, string | null>(
      sitesList.map((s) => [s.idSite, s.Descripcion]),
    );

    // Agrupar documentos subidos únicos por empleado (cuenta cuántos tipos de documentos distintos ha subido)
    const documentosSubidosMap = new Map<number, Set<number>>();
    for (const doc of documentosEmpleados) {
      if (doc.IdDocumento == null) continue;
      if (!documentosSubidosMap.has(doc.idEmpleado || 0)) {
        documentosSubidosMap.set(doc.idEmpleado || 0, new Set());
      }
      documentosSubidosMap.get(doc.idEmpleado || 0)!.add(doc.IdDocumento);
    }

    // Mapear documentos por puesto
    const docsPuestoMap = new Map<number, Set<number>>();
    for (const dp of documentosPuestoList) {
      if (!docsPuestoMap.has(dp.idPuesto)) {
        docsPuestoMap.set(dp.idPuesto, new Set());
      }
      docsPuestoMap.get(dp.idPuesto)!.add(dp.idDocumento);
    }

    // Mapear documentos adicionales por empleado
    const docsAdicionalesMap = new Map<number, Set<number>>();
    const adicionalesSeguros = Array.isArray(documentosAdicionalesList)
      ? documentosAdicionalesList
      : [];
    for (const da of adicionalesSeguros) {
      if (!docsAdicionalesMap.has(da.idEmpleado)) {
        docsAdicionalesMap.set(da.idEmpleado, new Set());
      }
      docsAdicionalesMap.get(da.idEmpleado)!.add(da.idDocumento);
    }

    const data = empleados.map((e) => {
      const expediente = expedienteMap.get(e.idEmpleado);

      // Calcular total de documentos requeridos para este empleado
      const reqPuesto = e.idPuesto
        ? docsPuestoMap.get(e.idPuesto) || new Set()
        : new Set();
      const reqAdicionales = docsAdicionalesMap.get(e.idEmpleado) || new Set();

      // Combinar conjunto único de documentos requeridos (puesto + adicionales)
      const totalRequeridosSet = new Set([...reqPuesto, ...reqAdicionales]);
      const totalRequeridos = totalRequeridosSet.size;

      // Calcular cuántos de esos requeridos ya fueron subidos por el empleado
      const subidosSet: any = documentosSubidosMap.get(e.idEmpleado) || new Set();
      let subidosRequeridosCount = 0;

      for (const docId of totalRequeridosSet) {
        if (subidosSet.has(docId)) {
          subidosRequeridosCount++;
        }
      }

      return {
        idEmpleado: e.idEmpleado,
        numeroEmpleado: e.numeroEmpleado ?? null,
        nombreCompleto: [e.nombre, e.primerApellido, e.segundoApellido]
          .filter(Boolean)
          .join(' '),
        curp: e.curp,
        idSite: e.idSite ?? null,
        site: e.idSite ? (siteMap.get(e.idSite) ?? null) : null,
        idPuesto: e.idPuesto,
        puesto: e.CatPuestos?.NombrePuesto ?? null,
        idArea: e.CatPuestos?.idArea ?? null,
        estatusExpediente: expediente?.idEstatus ?? null,
        documentosProgreso: {
          subidos: subidosRequeridosCount,
          total: totalRequeridos,
          texto: `${subidosRequeridosCount} de ${totalRequeridos}`,
        },
      };
    });

    return {
      data,
      total,
      currentPage: page,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async getExpediente(companyId: number, employeeId: number, user: ActiveUserDto) {
    if (!user.idTenant) {
      throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
    }

    const empleado = await this.prisma.empleados.findUnique({
      where: { idEmpleado: employeeId },
      include: { CatPuestos: { select: { NombrePuesto: true } } },
    });

    if (!empleado) {
      throw new NotFoundException('Empleado no encontrado');
    }
    if (empleado.idEmpresa !== null && empleado.idEmpresa !== companyId) {
      throw new ForbiddenException('El empleado no pertenece a esta empresa');
    }
    if (empleado.idTenant !== null && empleado.idTenant !== user.idTenant) {
      throw new ForbiddenException('El empleado no pertenece a esta empresa');
    }

    // Puesto y estatus del expediente
    const expediente = await this.prisma.expedientes.findFirst({
      where: { idEmpleado: employeeId, idTenant: user.idTenant },
      select: { idPuesto: true, idEstatus: true },
    });

    const idPuesto = empleado?.idPuesto ?? null;
    const estatusExpediente = expediente?.idEstatus ?? null;
    const [documentosRequeridos, documentosSubidos, infoEmpleado, catalogos, horarioEmpleado] =
      await Promise.all([
        idPuesto ? this.getDocumentsByPosition(idPuesto, employeeId) : Promise.resolve([]),
        this.getEmployeeDocuments(employeeId, user.idTenant),   // <-- idTenant agregado
        this.getEmployeeInfo(empleado),
        this.getCatalogs(),
        this.getEmployeeSchedule(employeeId),
      ]);

    return {
      success: true,
      documentosRequeridos,
      documentosSubidos,
      infoEmpleado,
      catalogos,
      horarioEmpleado,
      idPuesto,
      puesto: empleado.CatPuestos?.NombrePuesto ?? null,
      estatusExpediente,
      idCampania: infoEmpleado.personales?.idCampania ?? null,
      idEmpleado: employeeId,
    };
  }


  async getDocumentsByPosition(idPuesto: number, idEmpleado?: number) {
    const docsPuesto = await this.prisma.documentosPuesto.findMany({
      where: { idPuesto },
    });

    // Documentos adicionales marcados específicamente para este empleado
    const docsAdicionales = idEmpleado
      ? await this.prisma.$queryRaw<{ idDocumento: number }[]>`
          SELECT idDocumento FROM DocumentosAdicionalesEmpleado WHERE idEmpleado = ${idEmpleado};
        `
      : [];

    const idsDocumento = [
      ...new Set([
        ...docsPuesto.map((d) => d.idDocumento),
        ...docsAdicionales.map((d) => d.idDocumento),
      ]),
    ];

    if (idsDocumento.length === 0) return [];

    const catDocumentos = await this.prisma.catDocumentos.findMany({
      where: { IdDocumento: { in: idsDocumento }, Activo: true },
    });
    const catMap = new Map(catDocumentos.map((c) => [c.IdDocumento, c]));

    const idsObligatorios = new Set(docsPuesto.filter((d) => d.esObligatorio).map((d) => d.idDocumento));
    const idsAdicionales = new Set(docsAdicionales.map((d) => d.idDocumento));

    return idsDocumento
      .filter((id) => catMap.has(id))
      .map((id) => {
        const cat = catMap.get(id)!;
        return {
          id: cat.IdDocumento,
          nombre: cat.Descripcion,
          // Obligatorio si el puesto lo marca así, o si es un adicional (siempre se pide como obligatorio para ese empleado)
          obligatorio: idsObligatorios.has(id) || idsAdicionales.has(id),
        };
      });
  }

  async initExpediente(token: string) {
    let employeeId: number;

    // Desciframos y verificamos el JWT
    try {
      const payload = await this.jwtService.verifyAsync(token);

      employeeId = Number(payload.employee_id);
      if (!employeeId) throw new UnauthorizedException('El token no contiene un ID de empleado válido');
    } catch (error) {
      throw new UnauthorizedException('El enlace no es válido o ya ha expirado. Por favor contacte al reclutador para obtener un nuevo enlace.');
    }

    // Buscamos al empleado para extraer su companyId (idEmpresa)
    const empleado = await this.prisma.empleados.findUnique({
      where: { idEmpleado: employeeId },
      select: { idEmpresa: true, idTenant: true }
    });

    if (!empleado) throw new NotFoundException('El empleado asociado a este enlace no existe');
    const companyId = Number(empleado.idEmpresa);

    if (!empleado.idTenant) {
      throw new InternalServerErrorException('El empleado no tiene un tenant asignado.');
    }

    // Construimos un "usuario" mínimo con el tenant del propio empleado,
    // ya que este flujo público no tiene sesión ni ActiveUserDto real.
    const pseudoUser = { idTenant: empleado.idTenant } as ActiveUserDto;

    // Obtenemos y retornamos los datos del expediente con el formato esperado
    return await this.getExpediente(companyId, employeeId, pseudoUser);
  }

  async validateReEntryEligibility(
    companyId: number,
    employeeId: number,
    user: ActiveUserDto,
  ) {
    if (!user.idTenant) {
      throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
    }

    const empleado = await this.prisma.empleados.findFirst({
      where: {
        idEmpleado: employeeId,
        idTenant: user.idTenant,
        idEmpresa: companyId,
      },
      select: {
        idEmpleado: true,
        numeroEmpleado: true,
        nombre: true,
        primerApellido: true,
        segundoApellido: true,
        fechaIngreso: true,
        activo: true,
        idEmpresa: true,
        idTenant: true,
      },
    });

    if (!empleado) {
      throw new NotFoundException('Empleado no encontrado en la empresa.');
    }

    const nombreCompleto = [
      empleado.nombre,
      empleado.primerApellido,
      empleado.segundoApellido,
    ].filter(Boolean).join(' ');

    // 1. Si el empleado sigue activo, no procede el reingreso
    if (empleado.activo) {
      return {
        employeeId: empleado.idEmpleado,
        nombreCompleto,
        isInactive: false,
        hasTerminationProcess: false,
        allowed: false,
        requiresManualDecision: false,
        statusCode: 'EMPLOYEE_ACTIVE',
        message: 'El empleado se encuentra activo actualmente; no es posible registrar un reingreso.',
        fechaIngresoActual: null,
        antiguedadActual: null,
        esCandidatoRecontratacion: null,
        comentarioRecontratacion: null,
        monthsSinceTermination: null,
        minMonthsRequired: null,
        enforceRehireCandidate: null,
      };
    }

    // Cálculo de antigüedad acumulada con base en su fechaIngreso actual
    const antiguedadActual = this.calcularAntiguedadDesdeFechaIngreso(empleado.fechaIngreso);

    // 2. Obtener configuración de expedientes digitales para la empresa
    const config = await this.digitalFilesConfigService.getConfiguracionExpedientesDigitales(
      user.idTenant,
      companyId,
    );

    const enforceRehireCandidate = Boolean(config?.reentry?.enforceRehireCandidate);
    const minMonthsRequired = Math.max(0, Number(config?.reentry?.minMonthsSinceTermination ?? 0));

    // 3. Buscar el último movimiento de baja del empleado
    const ultimoMovimientoBaja = await this.prisma.movimientosInternos.findFirst({
      where: {
        idEmpleado: employeeId,
        idTenant: user.idTenant,
        idEmpresa: companyId,
        OR: [
          { CatTipoMovimiento: { is: { codigo: 'BAJA_PERSONAL' } } },
          { causaBaja: { not: null } },
        ],
      },
      orderBy: [
        { fechaEfectiva: 'desc' },
        { fechaRegistro: 'desc' },
        { idMovimiento: 'desc' },
      ],
      select: {
        idMovimiento: true,
        fechaEfectiva: true,
        fechaRespuesta: true,
        fechaRegistro: true,
        causaBaja: true,
        estatus: true,
      },
    });

    const detalleBaja = ultimoMovimientoBaja
      ? await this.prisma.detalleBajasPersonal.findUnique({
        where: {
          idMovimiento: ultimoMovimientoBaja.idMovimiento,
        },
        select: {
          idDetalleBaja: true,
          esCandidatoRecontratacion: true,
          comentarioRecontratacion: true,
          fechaRegistro: true,
        },
      })
      : null;

    // 4. Si no existe registro de proceso de baja, permitir decisión manual informada en el front
    if (!ultimoMovimientoBaja || !detalleBaja) {
      return {
        employeeId: empleado.idEmpleado,
        nombreCompleto,
        isInactive: true,
        hasTerminationProcess: false,
        allowed: true,
        requiresManualDecision: true,
        statusCode: 'NO_TERMINATION_PROCESS',
        message: 'Este empleado está inactivo, pero no cuenta con un proceso de baja registrado en el sistema. La decisión de reingresarlo queda bajo tu criterio.',
        fechaIngresoActual: this.formatDateOnlyUtc(empleado.fechaIngreso),
        antiguedadActual,
        esCandidatoRecontratacion: null,
        comentarioRecontratacion: null,
        monthsSinceTermination: null,
        minMonthsRequired,
        enforceRehireCandidate,
      };
    }

    const fechaBaja =
      ultimoMovimientoBaja.fechaEfectiva ??
      ultimoMovimientoBaja.fechaRespuesta ??
      ultimoMovimientoBaja.fechaRegistro;

    const monthsSinceTermination = this.calcularMesesTranscurridos(fechaBaja);
    const esCandidato = Boolean(detalleBaja.esCandidatoRecontratacion);
    const comentario = detalleBaja.comentarioRecontratacion ?? null;

    // 5. Validar tiempo mínimo transcurrido desde la baja
    if (minMonthsRequired > 0 && monthsSinceTermination < minMonthsRequired) {
      const mesesRestantes = minMonthsRequired - monthsSinceTermination;
      return {
        employeeId: empleado.idEmpleado,
        nombreCompleto,
        isInactive: true,
        hasTerminationProcess: true,
        allowed: false,
        requiresManualDecision: false,
        statusCode: 'MIN_MONTHS_NOT_MET',
        message: `El empleado fue dado de baja hace ${monthsSinceTermination} ${monthsSinceTermination === 1 ? 'mes' : 'meses'
          } y se requieren al menos ${minMonthsRequired} ${minMonthsRequired === 1 ? 'mes' : 'meses'
          } para recontratarlo (faltan ${mesesRestantes} ${mesesRestantes === 1 ? 'mes' : 'meses'
          }).`,
        fechaIngresoActual: null,
        antiguedadActual: null,
        terminationDate: fechaBaja,
        esCandidatoRecontratacion: detalleBaja.esCandidatoRecontratacion,
        comentarioRecontratacion: comentario,
        monthsSinceTermination,
        minMonthsRequired,
        enforceRehireCandidate,
      };
    }

    // 6. Validar candidato a recontratación según configuración
    if (enforceRehireCandidate && !esCandidato) {
      return {
        employeeId: empleado.idEmpleado,
        nombreCompleto,
        isInactive: true,
        hasTerminationProcess: true,
        allowed: false,
        requiresManualDecision: false,
        statusCode: 'NOT_REHIRE_CANDIDATE',
        message: 'De acuerdo con la configuración de expedientes digitales, no es posible recontratar a un colaborador que no está marcado como candidato a recontratación.',
        fechaIngresoActual: null,
        antiguedadActual: null,
        terminationDate: fechaBaja,
        esCandidatoRecontratacion: detalleBaja.esCandidatoRecontratacion,
        comentarioRecontratacion: comentario,
        monthsSinceTermination,
        minMonthsRequired,
        enforceRehireCandidate,
      };
    }

    // 7. Elegible para reingreso (con datos informativos de baja/candidatura y fecha de ingreso actual)
    return {
      employeeId: empleado.idEmpleado,
      nombreCompleto,
      isInactive: true,
      hasTerminationProcess: true,
      allowed: true,
      requiresManualDecision: false,
      statusCode: 'ELIGIBLE',
      message: !esCandidato
        ? 'El empleado no está marcado como candidato a recontratación, pero la configuración actual permite reingresarlo de forma informativa.'
        : 'El empleado cumple con los criterios configurados para su reingreso.',
      fechaIngresoActual: this.formatDateOnlyUtc(empleado.fechaIngreso),
      antiguedadActual,
      terminationDate: fechaBaja,
      esCandidatoRecontratacion: detalleBaja.esCandidatoRecontratacion,
      comentarioRecontratacion: comentario,
      monthsSinceTermination,
      minMonthsRequired,
      enforceRehireCandidate,
    };
  }

  private calcularAntiguedadDesdeFechaIngreso(fechaIngreso: Date | null | undefined) {
    if (!fechaIngreso) {
      return null;
    }

    const inicio = new Date(fechaIngreso);
    const hoy = new Date();

    if (Number.isNaN(inicio.getTime()) || inicio > hoy) {
      return {
        anios: 0,
        meses: 0,
        mesesTotales: 0,
        texto: 'Sin antigüedad registrada',
      };
    }

    let mesesTotales =
      (hoy.getFullYear() - inicio.getFullYear()) * 12 +
      (hoy.getMonth() - inicio.getMonth());

    if (hoy.getDate() < inicio.getDate()) {
      mesesTotales -= 1;
    }

    mesesTotales = Math.max(0, mesesTotales);
    const anios = Math.floor(mesesTotales / 12);
    const meses = mesesTotales % 12;

    const partes: string[] = [];
    if (anios > 0) {
      partes.push(`${anios} ${anios === 1 ? 'año' : 'años'}`);
    }
    if (meses > 0 || partes.length === 0) {
      partes.push(`${meses} ${meses === 1 ? 'mes' : 'meses'}`);
    }

    return {
      anios,
      meses,
      mesesTotales,
      texto: partes.join(' y '),
    };
  }

  async getCompanyDocuments(employeeId: number) {
    try {
      // Normalizar las rutas para enviarlas al frontend
      const helperBuildUrl = (ruta: string | null): string | null => {
        if (!ruta) return null;

        let cleanPath = ruta.replace(/\\/g, '/');
        cleanPath = cleanPath.replace(/^((\/RR-HH)?\/)?media\//i, '');
        cleanPath = cleanPath.replace(/^\/+/, '');

        return cleanPath;
      };

      // Formatear fechas
      const formatFecha = (dateInput: any): string | null => {
        if (!dateInput) return null;

        const d = new Date(dateInput);

        if (isNaN(d.getTime())) return '';

        const pad = (num: number) => String(num).padStart(2, '0');

        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      };

      // Obtener la ruta de la constancia PDF cuando se almacena un .cer
      const helperConstanciaUrl = (ruta: string | null): string | null => {
        if (!ruta) return null;

        let rutaConstancia = ruta;

        if (rutaConstancia.toLowerCase().endsWith('.cer')) {
          rutaConstancia = rutaConstancia.replace(/\.cer$/i, '_constancia.pdf');
        }

        return helperBuildUrl(rutaConstancia);
      };

      // Construir el objeto NOM151 con una estructura uniforme
      const helperBuildNom151 = (
        row: any,
        esDocumentoEmpresa = false,
      ) => ({
        certificado: !!row.codigoValidacion,
        codigoValidacion: row.codigoValidacion || null,
        hash: row.hash || null,
        urlConstancia: helperConstanciaUrl(row.rutaConstancia),
        estatus: row.estatusNOM151
          || (row.codigoValidacion && !esDocumentoEmpresa ? 'COMPLETADO' : null),
        claveMensaje: row.claveMensaje || null,
        fechaObtencion: formatFecha(row.fechaObtencion),
      });

      // 1. Documentos de empresa
      const rows = await this.prisma.$queryRaw<any[]>`
            SELECT
                de.idDocumentoEmpresa,
                de.nombre,
                de.rutaOriginal,
                de.rutaFirmado,
                de.fechaEnvio,
                de.fechaFirmado,
                n.codigoValidacion,
                n.hash,
                n.rutaConstancia,
                n.estatus AS estatusNOM151,
                n.claveMensaje,
                n.fechaObtencion
            FROM DocumentosEmpresa de
            LEFT JOIN DocumentosEmpresaNOM151 n
                ON n.idDocumentoEmpresa = de.idDocumentoEmpresa
            WHERE de.idEmpleado = ${employeeId}
            ORDER BY de.fechaEnvio DESC;
        `;

      const documentos = rows.map((row) => ({
        id: row.idDocumentoEmpresa,
        nombre: row.nombre,
        ruta: helperBuildUrl(row.rutaOriginal) || '',
        requereFirma: true,
        firmado: !!row.rutaFirmado,
        rutaFirmado: helperBuildUrl(row.rutaFirmado),
        fechaEnvio: formatFecha(row.fechaEnvio) || '',
        fechaFirmado: formatFecha(row.fechaFirmado),
        nom151: helperBuildNom151(row, true),
      }));

      // 2. Documentos generados relacionados directamente con el empleado,
      // excluyendo los que pertenecen a un contrato.
      const documentosGeneradosRows = await this.prisma.$queryRaw<any[]>`
            SELECT
                dg.id,
                dg.archivoGenerado AS rutaOriginal,
                dg.firmado,
                dg.fechaGeneracion,
                dg.codigoValidacionNOM151 AS codigoValidacion,
                dg.hashNOM151 AS hash,
                dg.archivoNom151 AS rutaConstancia,
                dg.fechaSellado AS fechaObtencion
            FROM DocumentosGenerados dg
            WHERE dg.idEmpleado = ${employeeId}
                AND dg.idContrato IS NULL
                AND dg.archivoGenerado IS NOT NULL
            ORDER BY dg.fechaGeneracion DESC;
        `;

      const documentosGenerados = documentosGeneradosRows.map((row) => {
        const rutaOriginal = helperBuildUrl(row.rutaOriginal) || '';

        // Obtener el nombre del archivo a partir de su ruta
        const nombreArchivo = rutaOriginal
          ? rutaOriginal.split('/').pop() || 'Documento generado'
          : 'Documento generado';

        return {
          id: -row.id,
          idDocumentoGenerado: row.id,
          nombre: nombreArchivo,
          ruta: rutaOriginal,
          requereFirma: true,
          firmado: !!row.firmado,
          rutaFirmado: null,
          fechaEnvio: formatFecha(row.fechaGeneracion) || '',
          fechaFirmado: null,
          tipo: 'DOCUMENTO_GENERADO',
          nom151: helperBuildNom151(row),
        };
      });

      // 3. Consultar el contrato más reciente del empleado
      const contratoRows = await this.prisma.$queryRaw<any[]>`
            SELECT
                c.idContrato,
                dg.id AS idDocumentoGenerado,
                dg.archivoGenerado AS rutaOriginal,
                dg.firmado,
                dg.fechaGeneracion,
                dg.codigoValidacionNOM151 AS codigoValidacion,
                dg.hashNOM151 AS hash,
                dg.archivoNom151 AS rutaConstancia,
                dg.fechaSellado AS fechaObtencion
            FROM Contratos c
            INNER JOIN DocumentosGenerados dg
                ON dg.idContrato = c.idContrato
            WHERE c.idEmpleado = ${employeeId}
                AND dg.archivoGenerado IS NOT NULL
            ORDER BY dg.fechaGeneracion DESC
            LIMIT 1;
        `;

      let contratoDocumento: any = null;

      if (contratoRows.length > 0) {
        const row = contratoRows[0];

        contratoDocumento = {
          id: -(row.idContrato),
          idDocumentoGenerado: row.idDocumentoGenerado,
          nombre: 'Contrato Laboral',
          ruta: helperBuildUrl(row.rutaOriginal) || '',
          requereFirma: true,
          firmado: !!row.firmado,
          rutaFirmado: null,
          fechaEnvio: formatFecha(row.fechaGeneracion) || '',
          fechaFirmado: null,
          tipo: 'CONTRATO',
          nom151: helperBuildNom151(row),
        };
      }

      // 4. Unificar los documentos y ordenarlos por fecha
      documentos.push(...documentosGenerados);

      if (contratoDocumento) {
        documentos.push(contratoDocumento);
      }

      documentos.sort((a, b) => {
        const fechaA = a.fechaEnvio
          ? new Date(a.fechaEnvio.replace(' ', 'T')).getTime()
          : 0;

        const fechaB = b.fechaEnvio
          ? new Date(b.fechaEnvio.replace(' ', 'T')).getTime()
          : 0;

        return fechaB - fechaA;
      });

      return { documentos };

    } catch (error: unknown) {
      const message = error instanceof Error
        ? error.message
        : 'Error interno del servidor al obtener documentos';

      this.logger.error(message);

      throw new InternalServerErrorException({ message });
    }
  }

  async getRecruitmentDocuments(companyId: number, employeeId: number) {
    try {
      // Normalizar las rutas para enviarlas al frontend.
      const helperBuildUrl = (ruta: string | null): string | null => {
        if (!ruta) return null;

        let cleanPath = ruta.replace(/\\/g, '/');
        cleanPath = cleanPath.replace(/^((\/RR-HH)?\/)?media\//i, '');
        cleanPath = cleanPath.replace(/^\/+/, '');

        return cleanPath;
      };

      // Formatear fechas.
      const formatFecha = (dateInput: any): string | null => {
        if (!dateInput) return null;

        const d = new Date(dateInput);

        if (isNaN(d.getTime())) return '';

        const pad = (num: number) => String(num).padStart(2, '0');

        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      };

      // Obtener la ruta de la constancia PDF cuando se almacena un .cer.
      const helperConstanciaUrl = (ruta: string | null): string | null => {
        if (!ruta) return null;

        let rutaConstancia = ruta;

        if (rutaConstancia.toLowerCase().endsWith('.cer')) {
          rutaConstancia = rutaConstancia.replace(/\.cer$/i, '_constancia.pdf');
        }

        return helperBuildUrl(rutaConstancia);
      };

      // Construir el objeto NOM151 con estructura uniforme.
      const helperBuildNom151 = (row: any) => ({
        certificado: !!row.codigoValidacion,
        codigoValidacion: row.codigoValidacion || null,
        hash: row.hash || null,
        urlConstancia: helperConstanciaUrl(row.rutaConstancia),
        estatus: row.estatusNOM151
          || (row.codigoValidacion ? 'COMPLETADO' : null),
        claveMensaje: row.claveMensaje || null,
        fechaObtencion: formatFecha(row.fechaObtencion),
      });

      // 1. Buscar la postulación relacionada con el empleado.
      const postulacionRows = await this.prisma.$queryRaw<any[]>`
            SELECT
                p.idPostulacion,
                p.nombre,
                p.primerApellido,
                p.segundoApellido,
                p.correo,
                p.telefono,
                p.rutaCV,
                p.fechaRegistro
            FROM RelEmpleadosPostulaciones rep
            INNER JOIN Postulaciones p
                ON p.idPostulacion = rep.idPostulacion
            WHERE rep.idEmpleado = ${employeeId}
            LIMIT 1;
        `;

      // El expediente de selección es opcional.
      if (postulacionRows.length === 0) {
        return {
          documentos: [],
        };
      }

      const postulacion = postulacionRows[0];

      // 2. Agregar el CV de la postulación.
      const documentos: any[] = [];

      if (postulacion.rutaCV) {
        documentos.push({
          id: 0,
          nombre: 'Currículum vitae',
          ruta: helperBuildUrl(postulacion.rutaCV) || '',
          requereFirma: false,
          firmado: false,
          rutaFirmado: null,
          fechaEnvio: formatFecha(postulacion.fechaRegistro) || '',
          fechaFirmado: null,
          tipo: 'CV',
          nom151: {
            certificado: false,
            codigoValidacion: null,
            hash: null,
            urlConstancia: null,
            estatus: null,
            claveMensaje: null,
            fechaObtencion: null,
          },
        });
      }

      // 3. Obtener documentos generados durante el proceso de selección.
      // Se relacionan mediante el idPostulacion guardado en idCandidato.
      const documentosGeneradosRows = await this.prisma.$queryRaw<any[]>`
            SELECT
                dg.id,
                dg.archivoGenerado AS rutaOriginal,
                dg.firmado,
                dg.fechaGeneracion,
                dg.codigoValidacionNOM151 AS codigoValidacion,
                dg.hashNOM151 AS hash,
                dg.archivoNom151 AS rutaConstancia,
                dg.fechaSellado AS fechaObtencion
            FROM DocumentosGenerados dg
            WHERE dg.idCandidato = ${postulacion.idPostulacion}
                AND dg.archivoGenerado IS NOT NULL
            ORDER BY dg.fechaGeneracion DESC;
        `;

      // 4. Formatear documentos generados.
      const documentosGenerados = documentosGeneradosRows.map((row) => {
        const rutaOriginal = helperBuildUrl(row.rutaOriginal) || '';

        const nombreArchivo = rutaOriginal
          ? rutaOriginal.split('/').pop() || 'Documento generado'
          : 'Documento generado';

        return {
          id: -row.id,
          idDocumentoGenerado: row.id,
          nombre: nombreArchivo,
          ruta: rutaOriginal,
          requereFirma: true,
          firmado: !!row.firmado,
          rutaFirmado: null,
          fechaEnvio: formatFecha(row.fechaGeneracion) || '',
          fechaFirmado: null,
          tipo: 'DOCUMENTO_GENERADO',
          nom151: helperBuildNom151(row),
        };
      });

      documentos.push(...documentosGenerados);

      // 5. Ordenar todos los documentos por fecha.
      documentos.sort((a, b) => {
        const fechaA = a.fechaEnvio
          ? new Date(a.fechaEnvio.replace(' ', 'T')).getTime()
          : 0;

        const fechaB = b.fechaEnvio
          ? new Date(b.fechaEnvio.replace(' ', 'T')).getTime()
          : 0;

        return fechaB - fechaA;
      });

      return {
        documentos,
      };

    } catch (error: unknown) {
      const message = error instanceof Error
        ? error.message
        : 'Error interno del servidor al obtener documentos del proceso de selección';

      this.logger.error(message);

      throw new InternalServerErrorException({ message });
    }
  }


  private async getEmployeeSchedule(employeeId: number) {
    const horarios = await this.prisma.$queryRaw<
      { DiaSemana: string | null; HoraEntrada: Date | null; HoraSalida: Date | null }[]
    >`
      SELECT DiaSemana, HoraEntrada, HoraSalida
      FROM HorariosEmpleado
      WHERE idEmpleado = ${employeeId};
    `;

    const formatearHora = (fecha: Date | null): string => {
      if (!fecha) return '';
      const d = new Date(fecha);
      const horas = String(d.getUTCHours()).padStart(2, '0');
      const minutos = String(d.getUTCMinutes()).padStart(2, '0');
      return `${horas}:${minutos}`;
    };

    return horarios.map((h) => ({
      dia: h.DiaSemana ?? '',
      horaEntrada: formatearHora(h.HoraEntrada),
      horaSalida: formatearHora(h.HoraSalida),
    }));
  }


  private async getEmployeeDocuments(employeeId: number, idTenant: number) {
    const docsEmpleado = await this.prisma.documentosEmpleado.findMany({
      where: { idEmpleado: employeeId, idTenant },
      orderBy: { fechaCarga: 'desc' },
    });
    if (docsEmpleado.length === 0) return {};

    const idsDocumento = [
      ...new Set(
        docsEmpleado
          .map((d) => d.IdDocumento)
          .filter((id): id is number => id != null),
      ),
    ];
    const catDocumentos = await this.prisma.catDocumentos.findMany({
      where: { IdDocumento: { in: idsDocumento } },
    });
    const catMap = new Map(catDocumentos.map((c) => [c.IdDocumento, c]));

    const documentosSubidos: Record<
      number,
      { archivos: { idDocumentoEmpleado: number; estatus: number | null; ruta: string; nombre: string; fecha: string; fechaEmision: string | null; fechaVencimiento: string | null; estatusVigencia: 'sin_vigencia' | 'vigente' | 'por_vencer' | 'vencido' }[]; habilitado: boolean }
    > = {};

    for (const doc of docsEmpleado) {
      if (doc.IdDocumento == null) continue;

      if (!documentosSubidos[doc.IdDocumento]) {
        documentosSubidos[doc.IdDocumento] = { archivos: [], habilitado: false };
      }

      const catDoc = catMap.get(doc.IdDocumento);

      documentosSubidos[doc.IdDocumento].archivos.push({
        idDocumentoEmpleado: doc.idDocumentoEmpleado,
        estatus: doc.idEstatusDocumento,
        ruta: this.normalizarRutaDocumento(doc.rutaArchivo),
        nombre: catDoc?.Descripcion ?? '',
        fecha: doc.fechaCarga ? doc.fechaCarga.toISOString().slice(0, 16).replace('T', ' ') : '',
        fechaEmision: doc.fechaEmision ? doc.fechaEmision.toISOString().slice(0, 10) : null,
        fechaVencimiento: doc.fechaVencimiento ? doc.fechaVencimiento.toISOString().slice(0, 10) : null,
        estatusVigencia: DigitalFilesQueries.calcularEstatusVigencia(
          doc.fechaVencimiento,
          catDoc?.diasAlertaPrevio ?? null,
        ),
      });

      if (doc.idEstatusDocumento === 1 || doc.idEstatusDocumento === 5) {
        documentosSubidos[doc.IdDocumento].habilitado = true;
      }
    }

    return documentosSubidos;
  }




  private normalizarRutaDocumento(ruta: string | null): string {
    if (!ruta) return '';
    let rutaRelativa = ruta;

    if (/^[A-Z]:[/\\]media/i.test(rutaRelativa)) {
      rutaRelativa = rutaRelativa.replace(/^[A-Z]:[/\\]media/i, '');
    } else {
      rutaRelativa = rutaRelativa.replace(/^(\/RR-HH)?\/media\//, '');
    }

    rutaRelativa = rutaRelativa.replace(/\\/g, '/').replace(/^\/+/, '');
    return `/media/${rutaRelativa}`;
  }


  private async getEmployeeInfo(empleado: { idEmpleado: number;[key: string]: any }) {
    const employeeId = empleado.idEmpleado;

    const [campania, genero, estadoCivil, tipoSanguineo, escolaridad, beneficiario, nacimiento, banco] =
      await Promise.all([
        empleado.idCampania
          ? this.prisma.catCampa_a.findUnique({ where: { idCampa_a: empleado.idCampania } })
          : null,
        empleado.idGenero
          ? this.prisma.catGenero.findUnique({ where: { idGenero: empleado.idGenero } })
          : null,
        empleado.idEstadoCivil
          ? this.prisma.catEstadoCivil.findUnique({ where: { idEstadoCivil: empleado.idEstadoCivil } })
          : null,
        empleado.idTipoSanguineo
          ? this.prisma.catTipoSanguineo.findUnique({ where: { idCatTipoSanguineo: empleado.idTipoSanguineo } })
          : null,
        empleado.idNivelEstudios
          ? this.prisma.catEscolaridad.findUnique({ where: { idNivelEstudios: empleado.idNivelEstudios } })
          : null,
        this.prisma.beneficiarios.findFirst({ where: { idEmpleado: employeeId } }),
        this.prisma.lugarNacimiento.findUnique({ where: { idEmpleado: employeeId } }),
        this.prisma.datosBancarios.findUnique({ where: { idEmpleado: employeeId } }),
      ]);

    const domicilioRows = await this.prisma.$queryRaw<
      {
        codigoPostal: string | null;
        calle: string | null;
        numeroExterior: string | null;
        numeroInterior: string | null;
        idColonia: number | null;
        nombreColonia: string | null;
        municipio: string | null;
        estado: string | null;
      }[]
    >`
      SELECT
        d.codigoPostal,
        d.calle,
        d.numeroExterior,
        d.numeroInterior,
        d.colonia AS nombreColonia,
        d.municipio,
        d.estado
      FROM DomicilioEmpleado d
      WHERE d.idEmpleado = ${employeeId}
      LIMIT 1
    `;
    const domicilio = domicilioRows[0] ?? null;

    const personales = {
      nombre: empleado.nombre,
      primerApellido: empleado.primerApellido,
      segundoApellido: empleado.segundoApellido,
      idCampania: empleado.idCampania,
      campania: campania?.descripcion ?? null,
      rfc: empleado.rfc,
      curp: empleado.curp,
      correo: empleado.correo,
      telefonoMovil: empleado.telefonoMovil,
      telefonoLocal: empleado.telefonoLocal,
      fechaNacimiento: empleado.fechaNacimiento
        ? empleado.fechaNacimiento.toISOString().split('T')[0]
        : '',
      idGenero: empleado.idGenero,
      genero: genero?.Descripcion ?? null,
      idEstadoCivil: empleado.idEstadoCivil,
      estadoCivil: estadoCivil?.Descripcion ?? null,
      idTipoSanguineo: empleado.idTipoSanguineo,
      tipoSanguineo: tipoSanguineo?.Descripcion ?? null,
      idNivelEstudios: empleado.idNivelEstudios,
      nivelEstudios: escolaridad?.Descripcion ?? null,
      nss: empleado.numeroSeguroSocial,
      tieneInfonavit: empleado.tieneInfonavit,
      numeroInfonavit: empleado.numeroInfonavit,
      tieneHijos: empleado.tieneHijos,
      numeroHijos: empleado.numeroHijos,
    };

    return {
      personales,
      beneficiario: beneficiario
        ? {
          nombre: beneficiario.nombre,
          primerApellido: beneficiario.primerApellido,
          segundoApellido: beneficiario.segundoApellido,
          fechaNacimiento: beneficiario.fechaNacimiento,
          parentesco: beneficiario.IdParentesco,
        }
        : {},
      nacimiento: nacimiento
        ? {
          lugar: nacimiento.lugar,
          pais: nacimiento.pais,
          nacionalidad: nacimiento.nacionalidad,
          estado: nacimiento.estado,
        }
        : {},
      domicilio: domicilio
        ? {
          codigoPostal: domicilio.codigoPostal,
          calle: domicilio.calle,
          numeroExterior: domicilio.numeroExterior,
          numeroInterior: domicilio.numeroInterior,
          idColonia: domicilio.idColonia,
          colonia: domicilio.nombreColonia,
          municipio: domicilio.municipio,
          estado: domicilio.estado,
        }
        : {},
      banco: banco ? { banco: banco.banco, cuenta: banco.cuentaBancaria } : {},
    };
  }


  private async getCatalogs() {
    const [generos, estadoCivil, tiposSanguineos, escolaridades, parentescos] = await Promise.all([
      this.prisma.catGenero.findMany({ where: { Activo: true } }),
      this.prisma.catEstadoCivil.findMany({ where: { Activo: true } }),
      this.prisma.catTipoSanguineo.findMany({ where: { Activo: true } }),
      this.prisma.catEscolaridad.findMany({ where: { Activo: true } }),
      this.prisma.catParentesco.findMany({ where: { Activo: true } }),
    ]);

    return {
      generos: generos.map((c) => ({ id: c.idGenero, nombre: c.Descripcion })),
      estado_civil: estadoCivil.map((c) => ({ id: c.idEstadoCivil, nombre: c.Descripcion })),
      tipos_sanguineos: tiposSanguineos.map((c) => ({ id: c.idCatTipoSanguineo, nombre: c.Descripcion })),
      escolaridades: escolaridades.map((c) => ({ id: c.idNivelEstudios, nombre: c.Descripcion })),
      parentescos: parentescos.map((c) => ({ id: c.IdParentesco, nombre: c.Descripcion })),
    };
  }

  // ─────────────────────────────────────────────────────────────
  // Lógica compartida de guardado: recibe el idEmpleado YA resuelto
  // (por CURP en el flujo privado, o por token en el flujo público)
  // y hace todo el trabajo pesado: guardar archivos, validar con
  // Nubarium, y correr la transacción de Prisma.
  // ─────────────────────────────────────────────────────────────
  private async processEmployeeDocuments(
    idEmpleado: number,
    empleadoData: any,
    documentoMap: Record<string, number>,
    idCampania: number | null,
    files: Array<Express.Multer.File>,
    usuarioRegistro: string,
    idTenant: number,
  ) {
    const curp = normalizarCurp(empleadoData.curp);
    if (!curp) throw new BadRequestException('El CURP del empleado es obligatorio');
    // Validar el CURP contra RENAPO antes de continuar
    const resultadoCurp = await this.nubariumService.consultarCurpRenapo(curp);
    if (!resultadoCurp.success) {
      throw new BadRequestException(
        `El CURP ${curp} no es válido según RENAPO: ${resultadoCurp.error || 'No se pudo verificar'}`
      );
    }

    // Validar el RFC contra el SAT antes de continuar (solo si el empleado lo capturó)
    const rfc = empleadoData.rfc?.toUpperCase().trim();
    if (rfc) {
      const resultadoRfc = await this.nubariumService.consultarRfcSat(rfc);
      if (!resultadoRfc.success) {
        throw new BadRequestException(
          `El RFC ${rfc} no es válido según el SAT: ${resultadoRfc.error || 'No se pudo verificar'}`
        );
      }
    }
    // Preparar carpetas y estructuras de control para los archivos
    const contadorPorTipo: Record<string, number> = {};
    const aceptados: DocumentoAceptado[] = [];
    const rechazados: DocumentoRechazado[] = [];
    const documentosAProcesar: Array<{
      idDocumento: number;
      rutaRelativa: string;
      fechaEmision: Date | null;
      fechaVencimiento: Date | null;
    }> = [];

    const tenantExpedientesPath = await this.mediaPathService.getTenantPath(this.mediaRoot, idTenant, 'expedientes');
    const carpetaTemp = path.join(tenantExpedientesPath, 'temp', curp);
    const carpetaFinal = path.join(tenantExpedientesPath, curp);
    await fs.ensureDir(carpetaTemp);
    await fs.ensureDir(carpetaFinal);

    const tenant = await this.prisma.catTenants.findUnique({
      where: { idTenant },
      select: { slug: true },
    });
    if (!tenant) {
      throw new InternalServerErrorException('No se encontró el tenant.');
    }

    if (files && files.length > 0) {
      for (const file of files) {
        const key = file.fieldname;
        const campoNormalizado = key.replace('[]', '');
        const idDocumento = documentoMap[campoNormalizado];

        if (!idDocumento) continue;

        // Obtener configuración de vigencia del catálogo de documentos
        const catDocumento = await this.prisma.catDocumentos.findUnique({
          where: { IdDocumento: Number(idDocumento) },
          select: { requiereVencimiento: true, diasVigenciaDefault: true },
        });

        const ext = path.extname(file.originalname).toLowerCase().replace('.', '');
        contadorPorTipo[key] = (contadorPorTipo[key] || 0) + 1;
        const sufijo = contadorPorTipo[key] === 1 ? '' : String(contadorPorTipo[key]);

        const nombreArchivo = `${campoNormalizado}${sufijo}_${curp}.${ext}`;
        const rutaTemp = path.join(carpetaTemp, nombreArchivo);
        const rutaFinal = path.join(carpetaFinal, nombreArchivo);
        const rutaRelativaBd = `${tenant.slug}/expedientes/${curp}/${nombreArchivo}`;

        await fs.writeFile(rutaTemp, file.buffer);

        const resultadoNubarium = await this.nubariumService.validarDocumentoNubarium(
          this.prisma,
          file.buffer,
          campoNormalizado,
          idEmpleado,
          idDocumento,
          nombreArchivo,
          rutaRelativaBd,
          usuarioRegistro,
          curp,
          empleadoData.numeroSeguroSocial,
          empleadoData.calle,
          catDocumento?.diasVigenciaDefault,
        );

        const esRechazoReal = !resultadoNubarium.validado && !resultadoNubarium.error_infraestructura;

        if (esRechazoReal) {
          try {
            await fs.remove(rutaTemp);
          } catch (err) { }

          rechazados.push({
            campo: campoNormalizado,
            archivo: nombreArchivo,
            motivo: resultadoNubarium.motivo_rechazo,
            http_status: resultadoNubarium.http_status,
          });

          this.logger.warn(`Nubarium rechazó '${nombreArchivo}' para empleado ${idEmpleado} — ${resultadoNubarium.motivo_rechazo}`);
          continue;
        }

        // Si el tipo de documento requiere vencimiento pero no se pudo determinar
        // una fecha (ni por Nubarium ni por el cálculo genérico), se rechaza —
        // criterio de aceptación: la fecha de vencimiento es obligatoria en ese caso.
        if (catDocumento?.requiereVencimiento && !resultadoNubarium.vigencia?.fechaVencimiento && !resultadoNubarium.advertencia && !resultadoNubarium.error_infraestructura) {
          try {
            await fs.remove(rutaTemp);
          } catch (err) { }

          rechazados.push({
            campo: campoNormalizado,
            archivo: nombreArchivo,
            motivo: 'No se pudo determinar la fecha de vencimiento requerida para este documento.',
            http_status: resultadoNubarium.http_status,
          });

          this.logger.warn(`Documento '${nombreArchivo}' requiere vencimiento pero no se pudo calcular la fecha.`);
          continue;
        }

        await fs.copy(rutaTemp, rutaFinal);

        documentosAProcesar.push({
          idDocumento: Number(idDocumento),
          rutaRelativa: rutaRelativaBd,
          fechaEmision: resultadoNubarium.vigencia?.fechaEmision ?? null,
          fechaVencimiento: resultadoNubarium.vigencia?.fechaVencimiento ?? null,
        });

        const entry: any = {
          campo: campoNormalizado,
          archivo: nombreArchivo,
          score: resultadoNubarium.score,
        };

        if (resultadoNubarium.error_infraestructura || resultadoNubarium.advertencia) {
          entry.advertencia = resultadoNubarium.motivo_rechazo;
        }

        aceptados.push(entry);
      }
    }

    if (rechazados.length > 0) {
      throw new BadRequestException({
        success: false,
        message: `${rechazados.length} documento(s) no pasaron la validación de Nubarium.`,
        id_empleado: idEmpleado,
        aceptados,
        rechazados,
      });
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.empleados.update({
          where: { idEmpleado: idEmpleado },
          data: {
            nombre: empleadoData.nombre,
            primerApellido: empleadoData.primerApellido,
            segundoApellido: empleadoData.segundoApellido,
            idGenero: empleadoData.idGenero ? parseInt(empleadoData.idGenero, 10) : undefined,
            numeroSeguroSocial: empleadoData.numeroSeguroSocial,
            idEstadoCivil: empleadoData.idEstadoCivil ? parseInt(empleadoData.idEstadoCivil, 10) : undefined,
            fechaNacimiento: empleadoData.fechaNacimiento ? new Date(empleadoData.fechaNacimiento) : undefined,
            correo: empleadoData.correo,
            rfc: empleadoData.rfc,
            telefonoMovil: empleadoData.telefonoMovil,
            telefonoLocal: empleadoData.telefonoLocal,
            idNivelEstudios: empleadoData.idNivelEstudios ? parseInt(empleadoData.idNivelEstudios, 10) : undefined,
            idCampania: idCampania
          }
        });

        await DigitalFilesQueries.upsertLugarNacimiento(tx, idEmpleado, empleadoData);
        await DigitalFilesQueries.upsertDomicilio(tx, idEmpleado, empleadoData);
        await DigitalFilesQueries.upsertDatosBancarios(tx, idEmpleado, empleadoData.banco, empleadoData.cuenta_bancaria);

        for (const doc of documentosAProcesar) {
          await DigitalFilesQueries.subirDocumentoEmpleado(
            tx,
            idEmpleado,
            doc.idDocumento,
            doc.rutaRelativa,
            usuarioRegistro,
            '',
            doc.fechaEmision,
            doc.fechaVencimiento,
          );
        }

        // ── Actualizar horario del empleado (si se envió) ──
        if (empleadoData.schedules && Array.isArray(empleadoData.schedules) && empleadoData.schedules.length > 0) {
          await tx.$executeRaw`DELETE FROM HorariosEmpleado WHERE idEmpleado = ${idEmpleado};`;

          for (const horario of empleadoData.schedules) {
            await tx.$executeRaw`
              INSERT INTO HorariosEmpleado (idEmpleado, DiaSemana, HoraEntrada, HoraSalida)
              VALUES (
                ${idEmpleado},
                ${horario.dia},
                ${horario.horaEntrada + ':00'},
                ${horario.horaSalida + ':00'}
              );
            `;
          }
        }
      }, {
        maxWait: 5000,
        timeout: 25000
      });

      return {
        success: true,
        message: 'Empleado registrado y documentos subidos correctamente',
        id_empleado: idEmpleado,
        aceptados,
      };

    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Error en transacciones Prisma';
      const stack = error instanceof Error ? error.stack : undefined;
      this.logger.error('Error procesando la transacción de base de datos de empleados', stack);
      throw new InternalServerErrorException({ success: false, message });
    }
  }

  // ─────────────────────────────────────────────────────────────
  // POST .../digital-files/employee
  // Flujo PRIVADO (RH logueado): resuelve el idEmpleado por CURP
  // ─────────────────────────────────────────────────────────────
  async insertEmployeeWithFiles(
    empleadoJsonRaw: string,
    documentoMapRaw: string,
    idCampaniaRaw: string,
    files: Array<Express.Multer.File>,
    user?: ActiveUserDto
  ) {
    if (!empleadoJsonRaw) throw new BadRequestException('Falta la información del empleado');

    let empleadoData: any;
    let documentoMap: Record<string, number>;

    try {
      empleadoData = JSON.parse(empleadoJsonRaw);
      documentoMap = documentoMapRaw ? JSON.parse(documentoMapRaw) : {};
    } catch (e) {
      throw new BadRequestException('Formato JSON inválido en empleado_json o documento_map');
    }

    const idCampania = idCampaniaRaw ? parseInt(idCampaniaRaw, 10) : null;
    const usuarioRegistro = user?.username || 'sistema';
    const curp = normalizarCurp(empleadoData.curp);

    if (!curp) throw new BadRequestException('El CURP del empleado es obligatorio');

    const idEmpleado = await DigitalFilesQueries.findIdByCURP(this.prisma, curp);
    if (!idEmpleado) throw new BadRequestException('Empleado no encontrado por el CURP proporcionado');

    if (!user?.idTenant) {
      throw new BadRequestException('El usuario no tiene un tenant asignado.');
    }
    return this.processEmployeeDocuments(idEmpleado, empleadoData, documentoMap, idCampania, files, usuarioRegistro, user.idTenant);
  }




  // ─────────────────────────────────────────────────────────────
  // POST .../digital-files/:token/public
  // Flujo PÚBLICO (candidato sin sesión): resuelve el idEmpleado
  // verificando el JWT del token, igual que initExpediente.
  // ─────────────────────────────────────────────────────────────
  async insertEmployeeWithFilesPublic(
    token: string,
    empleadoJsonRaw: string,
    documentoMapRaw: string,
    idCampaniaRaw: string,
    files: Array<Express.Multer.File>,
  ) {
    let employeeId: number;
    try {
      const payload = await this.jwtService.verifyAsync(token);
      employeeId = Number(payload.employee_id);
      if (!employeeId) throw new UnauthorizedException('El token no contiene un ID de empleado válido');
    } catch (error) {
      throw new UnauthorizedException('El enlace no es válido o ya ha expirado.');
    }

    // Resolvemos el idTenant desde el propio empleado, ya que este flujo público
    // no tiene sesión ni ActiveUserDto disponible.
    const empleado = await this.prisma.empleados.findUnique({
      where: { idEmpleado: employeeId },
      select: { idTenant: true },
    });

    if (!empleado?.idTenant) {
      throw new InternalServerErrorException('No se pudo determinar el tenant del empleado.');
    }

    if (!empleadoJsonRaw) throw new BadRequestException('Falta la información del empleado');

    let empleadoData: any;
    let documentoMap: Record<string, number>;

    try {
      empleadoData = JSON.parse(empleadoJsonRaw);
      documentoMap = documentoMapRaw ? JSON.parse(documentoMapRaw) : {};
    } catch (e) {
      throw new BadRequestException('Formato JSON inválido en empleado_json o documento_map');
    }

    const idCampania = idCampaniaRaw ? parseInt(idCampaniaRaw, 10) : null;

    return this.processEmployeeDocuments(employeeId, empleadoData, documentoMap, idCampania, files, 'candidato', empleado.idTenant);
  }

  private getTodayDateOnlyString(): string {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private formatDateOnlyUtc(date: Date | string | null | undefined): string | null {
    if (!date) return null;
    const parsed = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(parsed.getTime())) return null;
    const year = parsed.getUTCFullYear();
    const month = String(parsed.getUTCMonth() + 1).padStart(2, '0');
    const day = String(parsed.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  async processReEntry(
    companyId: number,
    employeeId: number,
    dto: ProcessReEntryDto,
    user: ActiveUserDto,
  ) {
    if (!user.idTenant) {
      throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
    }

    // 1. Validar elegibilidad con las mismas reglas de configuración y baja
    const eligibility = await this.validateReEntryEligibility(
      companyId,
      employeeId,
      user,
    );

    if (!eligibility.allowed) {
      throw new BadRequestException(eligibility.message);
    }

    if (eligibility.requiresManualDecision && !dto.confirmManualDecision) {
      throw new BadRequestException(
        'Este empleado no tiene un proceso de baja registrado; debes confirmar manualmente el reingreso.',
      );
    }

    // 2. Resolver fechaIngreso (mantener actual si keepCurrentHireDate y existe, o usar la enviada)
    const fechaIngresoActualStr = this.formatDateOnlyUtc(eligibility.fechaIngresoActual);
    const keepCurrent = Boolean(dto.keepCurrentHireDate && fechaIngresoActualStr);

    const fechaIngresoFinalStr = keepCurrent
      ? fechaIngresoActualStr!
      : dto.fechaIngreso.slice(0, 10);

    const fechaIngresoDate = this.parseDateOnlyUtc(fechaIngresoFinalStr);

    // 3. Fecha de reingreso = fecha actual en que se ejecuta la petición (solo año-mes-día)
    const fechaReingresoStr = this.getTodayDateOnlyString();
    const fechaReingresoDate = this.parseDateOnlyUtc(fechaReingresoStr);

    // 4. Reactivar empleado y actualizar fechaIngreso + fechaReingreso
    const empleadoActualizado = await this.prisma.empleados.update({
      where: {
        idEmpleado: employeeId,
      },
      data: {
        activo: true,
        fechaIngreso: fechaIngresoDate,
        fechaReingreso: fechaReingresoDate,
      },
      select: {
        idEmpleado: true,
        numeroEmpleado: true,
        nombre: true,
        primerApellido: true,
        segundoApellido: true,
        fechaIngreso: true,
        fechaReingreso: true,
        activo: true,
        idEmpresa: true,
        idTenant: true,
      },
    });

    this.logger.log(
      `Reingreso procesado para empleado ${employeeId} en empresa ${companyId} (tenant ${user.idTenant}) con fechaIngreso ${fechaIngresoFinalStr} (keepCurrent=${keepCurrent}) y fechaReingreso ${fechaReingresoStr}`,
    );

    return {
      message: 'Reingreso registrado exitosamente.',
      data: {
        ...empleadoActualizado,
        nombreCompleto: eligibility.nombreCompleto,
      },
    };
  }


  // ─────────────────────────────────────────────────────────────
  // GET .../digital-files/:employeeId/status-history
  // Estatus actual + catálogo + historial de cambios
  // ─────────────────────────────────────────────────────────────
  async getStatusHistory(employeeId: number, user: ActiveUserDto) {
    if (!user.idTenant) {
      throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
    }

    const expediente = await this.prisma.expedientes.findFirst({
      where: { idEmpleado: employeeId, idTenant: user.idTenant },
      orderBy: { idExpediente: 'desc' },
    });

    if (!expediente) {
      throw new NotFoundException('Expediente no encontrado.');
    }

    const [estatusActualCat, catalogo, historialRaw] = await Promise.all([
      expediente.idEstatus
        ? this.prisma.catEstatusExpedientes.findUnique({ where: { IdEstatus: expediente.idEstatus } })
        : null,
      this.prisma.catEstatusExpedientes.findMany({ where: { Activo: true } }),
      this.prisma.historialExpediente.findMany({
        where: { idExpediente: expediente.idExpediente, idTenant: user.idTenant },
        orderBy: { fechaCambio: 'desc' },
      }),
    ]);

    // Resolver nombres de estatus anterior/nuevo para cada fila del historial
    const idsEstatus = [
      ...new Set(
        historialRaw.flatMap((h) => [h.idEstatusAnterior, h.idEstatusNuevo]).filter((id): id is number => id != null),
      ),
    ];
    const estatusMap = new Map(
      (await this.prisma.catEstatusExpedientes.findMany({ where: { IdEstatus: { in: idsEstatus } } })).map((e) => [
        e.IdEstatus,
        e.Descripcion,
      ]),
    );

    const historial = historialRaw.map((h) => ({
      fecha: h.fechaCambio,
      estatusAnterior: h.idEstatusAnterior != null ? estatusMap.get(h.idEstatusAnterior) || 'N/A' : 'N/A',
      estatusNuevo: h.idEstatusNuevo != null ? estatusMap.get(h.idEstatusNuevo) || 'N/A' : 'N/A',
      comentario: h.comentario || '',
      usuario: h.usuario || '',
    }));

    return {
      success: true,
      estatusActual: estatusActualCat?.Descripcion ?? null,
      idEstatusActual: expediente.idEstatus,
      estatusCatalogo: catalogo.map((c) => ({ id: c.IdEstatus, descripcion: c.Descripcion })),
      historial,
    };
  }

  // ─────────────────────────────────────────────────────────────
  // POST .../digital-files/:employeeId/status
  // Cambiar estatus del expediente + registrar en historial
  // ─────────────────────────────────────────────────────────────
  async updateExpedienteStatus(employeeId: number, nuevoEstatus: number, comentario: string, user: ActiveUserDto) {
    if (!user.idTenant) {
      throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
    }


    const expediente = await this.prisma.expedientes.findFirst({
      where: { idEmpleado: employeeId, idTenant: user.idTenant },
      orderBy: { idExpediente: 'desc' },
    });

    if (!expediente) {
      throw new NotFoundException('Expediente no encontrado.');
    }

    const idEstatusAnterior = expediente.idEstatus;

    await this.prisma.$transaction([
      this.prisma.expedientes.update({
        where: { idExpediente: expediente.idExpediente },
        data: {
          idEstatus: nuevoEstatus,
          fechaActualizacion: new Date(),
          usuarioActualizacion: user.username,
        },
      }),
      this.prisma.historialExpediente.create({
        data: {
          idExpediente: expediente.idExpediente,
          idTenant: user.idTenant,
          idEstatusAnterior,
          idEstatusNuevo: nuevoEstatus,
          fechaCambio: new Date(),
          usuario: user.username,
          comentario,
        },
      }),
    ]);

    return { success: true, message: 'Estatus del expediente actualizado correctamente.' };
  }


  // ─────────────────────────────────────────────────────────────
  // GET .../digital-files/document-status-catalog
  // ─────────────────────────────────────────────────────────────
  async getDocumentStatusCatalog() {
    const estatuses = await this.prisma.catEstatusDocumentos.findMany();
    return estatuses.map((e) => ({ id: e.idEstatusDocumento, descripcion: e.Descripcion }));
  }

  // ─────────────────────────────────────────────────────────────
  // POST .../digital-files/documents/:idDocumentoEmpleado/status
  // Actualiza el estatus de UN documento específico + historial.
  // Si el nuevo estatus es Rechazado (5), notifica por correo al
  // empleado con la lista de documentos rechazados/pendientes.
  // Si todos los documentos del empleado quedan en estatus 4 (Aceptado),
  // marca el expediente completo automáticamente (igual que el sistema antiguo).
  // ─────────────────────────────────────────────────────────────
  async updateDocumentStatus(
    idDocumentoEmpleado: number,
    nuevoEstatus: number,
    comentario: string,
    user: ActiveUserDto,
  ) {

    if (!user.idTenant) {
      throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
    }

    const doc = await this.prisma.documentosEmpleado.findFirst({
      where: { idDocumentoEmpleado, idTenant: user.idTenant },
    });
    if (!doc) throw new NotFoundException('Documento no encontrado.');

    const estatusAnterior = doc.idEstatusDocumento;

    await this.prisma.documentosEmpleado.update({
      where: { idDocumentoEmpleado },
      data: { idEstatusDocumento: nuevoEstatus },
    });

    await this.prisma.$executeRaw`
        INSERT INTO HistorialDocumentosCandidato (idDocumentoCandidato, rutaArchivo, usuario, comentario, estatusAnterior, estatusActual)
        VALUES (${idDocumentoEmpleado}, ${doc.rutaArchivo}, ${user.username}, ${comentario}, ${estatusAnterior}, ${nuevoEstatus});
      `;

    if (doc.idEmpleado) {
      const pendientes = await this.prisma.documentosEmpleado.count({
        where: { idEmpleado: doc.idEmpleado, idEstatusDocumento: { not: 4 }, idTenant: user.idTenant },
      });

      if (pendientes === 0) {
        const expediente = await this.prisma.expedientes.findFirst({
          where: { idEmpleado: doc.idEmpleado, idTenant: user.idTenant },   // <-- nuevo
          orderBy: { idExpediente: 'desc' },
        });

        if (expediente && expediente.idEstatus !== 4) {
          await this.prisma.$transaction([
            this.prisma.expedientes.update({
              where: { idExpediente: expediente.idExpediente },
              data: { idEstatus: 4, fechaActualizacion: new Date(), usuarioActualizacion: user.username },
            }),
            this.prisma.historialExpediente.create({
              data: {
                idExpediente: expediente.idExpediente,
                idTenant: user.idTenant,   // <-- nuevo
                idEstatusAnterior: expediente.idEstatus,
                idEstatusNuevo: 4,
                fechaCambio: new Date(),
                usuario: user.username,
                comentario: 'Cambio automático: todos los documentos fueron aceptados',
              },
            }),
          ]);
        }
      }
    }

    try {
      if (doc.idEmpleado && (nuevoEstatus === 1 || nuevoEstatus === 5)) {
        const empleado = await this.prisma.empleados.findUnique({
          where: { idEmpleado: doc.idEmpleado },
          select: { idEmpresa: true, idTenant: true },
        });
        const catalogo = doc.IdDocumento
          ? await this.prisma.catDocumentos.findUnique({
            where: { IdDocumento: doc.IdDocumento },
            select: { Descripcion: true },
          })
          : null;
        if (empleado?.idEmpresa && empleado.idTenant) {
          emitirHecho(this.eventos, COMMS_EVENTO_DOCUMENTO, {
            tipo: nuevoEstatus === 5 ? 'RECHAZADO' : 'FALTANTE',
            idTenant: empleado.idTenant,
            idEmpresa: empleado.idEmpresa,
            idEmpleado: doc.idEmpleado,
            idDocumentoEmpleado,
            documento: catalogo?.Descripcion?.trim() || 'documento',
            fechaLimite: doc.fechaVencimiento ? doc.fechaVencimiento.toISOString().slice(0, 10) : null,
          });
        }
      }
    } catch {
      // El cambio de estatus ya quedó guardado.
    }

    return { success: true, message: 'Estatus del documento actualizado correctamente.' };
  }

  // ─────────────────────────────────────────────────────────────
  // POST .../digital-files/:employeeId/notify-rejected
  // Envía un solo correo al empleado con la lista completa de
  // documentos actualmente rechazados. Se dispara manualmente
  // desde el botón "Notificar Rechazados" en el front.
  // ─────────────────────────────────────────────────────────────
  async notifyRejectedDocuments(employeeId: number) {
    const empleado = await this.prisma.empleados.findUnique({
      where: { idEmpleado: employeeId },
      select: { nombre: true, primerApellido: true, segundoApellido: true, correo: true, telefonoMovil: true },
    });

    if (!empleado) throw new NotFoundException('Empleado no encontrado.');
    if (!empleado.correo) throw new BadRequestException('El empleado no tiene un correo registrado.');

    const documentosRechazados = await this.prisma.$queryRaw<{ nombre: string }[]>`
      SELECT CD.Descripcion AS nombre
      FROM DocumentosEmpleado DE
      INNER JOIN CatDocumentos CD ON CD.IdDocumento = DE.IdDocumento
      WHERE DE.idEmpleado = ${employeeId} AND DE.idEstatusDocumento = 5;
    `;

    if (documentosRechazados.length === 0) {
      throw new BadRequestException('Este empleado no tiene documentos rechazados actualmente.');
    }

    // Generamos un token fresco (por si el original ya expiró o ya se usó)
    const frontUrl = this.configService.get<string>('FRONT_URL') || '';
    const token = this.jwtService.sign({ employee_id: employeeId }, { expiresIn: '30d' });
    const uploadLink = `${frontUrl}upload-information/${token}`;

    await this.prisma.$executeRaw`
      UPDATE Empleados
      SET uploadLink = ${uploadLink}, token = ${token}
      WHERE idEmpleado = ${employeeId};
    `;

    await this.notifications.notify({
      userUuid: String(employeeId),
      notificationTypeCode: 'DOCUMENT_REJECTED',
      to: empleado.correo,
      phone: empleado.telefonoMovil || undefined,
      subject: 'Documentación Rechazada o Pendiente',
      context: {
        nombre_completo: [empleado.nombre, empleado.primerApellido, empleado.segundoApellido]
          .filter(Boolean)
          .join(' '),
        documentos: documentosRechazados.map((d) => d.nombre),
        liga: uploadLink,
      },
    });

    return { success: true, message: 'Notificación enviada correctamente.' };
  }

  // ─────────────────────────────────────────────────────────────
  // POST .../digital-files/:employeeId/notify-expiring
  // Envía un solo correo al empleado con la lista de documentos
  // próximos a vencer o ya vencidos. Se dispara manualmente desde
  // el botón "Notificar Vencimientos" en el front, o de forma
  // automática desde el cron semanal.
  // ─────────────────────────────────────────────────────────────
  async notifyExpiringDocuments(employeeId: number) {
    const empleado = await this.prisma.empleados.findUnique({
      where: { idEmpleado: employeeId },
      select: { nombre: true, primerApellido: true, segundoApellido: true, correo: true, telefonoMovil: true },
    });

    if (!empleado) throw new NotFoundException('Empleado no encontrado.');
    if (!empleado.correo) throw new BadRequestException('El empleado no tiene un correo registrado.');

    const documentosConVigencia = await this.prisma.$queryRaw <
      { nombre: string; fechaVencimiento: Date; diasAlertaPrevio: number }[]
    >`

      SELECT CD.Descripcion AS nombre, DE.fechaVencimiento, CD.diasAlertaPrevio
      FROM DocumentosEmpleado DE
      INNER JOIN CatDocumentos CD ON CD.IdDocumento = DE.IdDocumento
      WHERE DE.idEmpleado = ${employeeId}
        AND CD.requiereVencimiento = 1
        AND DE.fechaVencimiento IS NOT NULL;
    `;


    // Reutilizamos el mismo cálculo de semáforo que ya usa el expediente,
    // para no duplicar la lógica de "por_vencer"/"vencido" en dos lugares.
    const documentosPorNotificar = documentosConVigencia
      .map((doc) => ({
        nombre: doc.nombre,
        fechaVencimiento: doc.fechaVencimiento,
        estatusVigencia: DigitalFilesQueries.calcularEstatusVigencia(doc.fechaVencimiento, doc.diasAlertaPrevio),
      }))
      .filter((doc) => doc.estatusVigencia === 'por_vencer' || doc.estatusVigencia === 'vencido');

    if (documentosPorNotificar.length === 0) {
      throw new BadRequestException('Este empleado no tiene documentos por vencer o vencidos actualmente.');
    }

    const frontUrl = this.configService.get<string>('FRONT_URL') || '';
    const token = this.jwtService.sign({ employee_id: employeeId }, { expiresIn: '30d' });
    const uploadLink = `${frontUrl}upload-information/${token}`;

    await this.prisma.$executeRaw`
      UPDATE Empleados
      SET uploadLink = ${uploadLink}, token = ${token}
      WHERE idEmpleado = ${employeeId};
    `;

    await this.notifications.notify({
      userUuid: String(employeeId),
      notificationTypeCode: 'DOCUMENT_EXPIRING',
      to: empleado.correo,
      phone: empleado.telefonoMovil || undefined,
      subject: 'Documentos próximos a vencer',
      context: {
        nombre_completo: [empleado.nombre, empleado.primerApellido, empleado.segundoApellido]
          .filter(Boolean)
          .join(' '),
        documentos: documentosPorNotificar.map(
          (d) => `${d.nombre} (vence: ${d.fechaVencimiento.toISOString().split('T')[0]})`,
        ),
        liga: uploadLink,
      },
    });

    return { success: true, message: 'Notificación de vencimiento enviada correctamente.' };
  }

  @Cron('0 7 * * *') // todos los días a las 7:00 am
  async cronNotificarVencimientos() {
    this.logger.log('Iniciando revisión diaria de documentos por vencer...');

    const documentosConVigencia = await this.prisma.$queryRaw<
      { idEmpleado: number; idDocumentoEmpleado: number; fechaVencimiento: Date; diasAlertaPrevio: number; nombre: string | null; idEmpresa: number | null; idTenant: number | null }[]
    >`
    SELECT DE.idEmpleado, DE.idDocumentoEmpleado, DE.fechaVencimiento, CD.diasAlertaPrevio,
           CD.Descripcion AS nombre, E.idEmpresa AS idEmpresa, E.idTenant AS idTenant
    FROM DocumentosEmpleado DE
    INNER JOIN CatDocumentos CD ON CD.IdDocumento = DE.IdDocumento
    LEFT JOIN Empleados E ON E.idEmpleado = DE.idEmpleado
    WHERE CD.requiereVencimiento = 1
      AND DE.fechaVencimiento IS NOT NULL
      AND DE.idEmpleado IS NOT NULL
      AND (
        DE.fechaUltimaNotificacionVencimiento IS NULL
        OR DE.fechaUltimaNotificacionVencimiento < DATE_SUB(NOW(), INTERVAL 7 DAY)
      );
  `;

    const idsEmpleadoANotificar = [
      ...new Set(
        documentosConVigencia
          .filter((doc) => {
            const estatus = DigitalFilesQueries.calcularEstatusVigencia(doc.fechaVencimiento, doc.diasAlertaPrevio);
            return estatus === 'por_vencer' || estatus === 'vencido';
          })
          .map((doc) => doc.idEmpleado),
      ),
    ];

    for (const doc of documentosConVigencia) {
      const estatus = DigitalFilesQueries.calcularEstatusVigencia(doc.fechaVencimiento, doc.diasAlertaPrevio);
      if (estatus !== 'por_vencer' && estatus !== 'vencido') continue;
      if (!doc.idEmpresa || !doc.idTenant) continue;
      emitirHecho(this.eventos, COMMS_EVENTO_DOCUMENTO, {
        tipo: 'POR_VENCER',
        idTenant: doc.idTenant,
        idEmpresa: doc.idEmpresa,
        idEmpleado: doc.idEmpleado,
        idDocumentoEmpleado: doc.idDocumentoEmpleado,
        documento: doc.nombre?.trim() || 'documento',
        fechaLimite: new Date(doc.fechaVencimiento).toISOString().slice(0, 10),
      });
    }

    this.logger.log(`Se encontraron ${idsEmpleadoANotificar.length} empleado(s) con documentos por vencer/vencidos.`);

    for (const idEmpleado of idsEmpleadoANotificar) {
      try {
        await this.notifyExpiringDocuments(idEmpleado);

        // Marcamos la fecha de notificación SOLO en los documentos de
        // este empleado que sí calificaron (con vigencia, sin notificar
        // recientemente), para no resetear el contador de otros documentos
        // suyos que no aplicaban todavía.
        await this.prisma.$executeRaw`
        UPDATE DocumentosEmpleado DE
        INNER JOIN CatDocumentos CD ON CD.IdDocumento = DE.IdDocumento
        SET DE.fechaUltimaNotificacionVencimiento = NOW()
        WHERE DE.idEmpleado = ${idEmpleado}
          AND CD.requiereVencimiento = 1
          AND DE.fechaVencimiento IS NOT NULL;
      `;

        this.logger.log(`Notificación de vencimiento enviada al empleado ${idEmpleado}.`);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Error desconocido';
        this.logger.warn(`No se pudo notificar al empleado ${idEmpleado}: ${message}`);
      }
    }

    this.logger.log('Revisión diaria de documentos por vencer finalizada.');
  }

  async getVencimientosDashboard(
    companyId: number,
    filtros: {
      estado?: 'vigente' | 'por_vencer' | 'vencido';
      idArea?: number;
      idSite?: number;
      idPuesto?: number;
      fechaDesde?: string;
      fechaHasta?: string;
    },
  ) {
    const rows = await this.prisma.$queryRaw<any[]>`
    SELECT
      DE.idDocumentoEmpleado,
      E.idEmpleado,
      E.nombre, E.primerApellido, E.segundoApellido,
      E.idPuesto, P.NombrePuesto,
      P.idArea, A.Descripcion AS areaNombre,
      E.idSite, S.Descripcion AS siteNombre,
      CD.IdDocumento, CD.Descripcion AS documentoNombre,
      DE.fechaVencimiento, DE.fechaEmision,
      CD.diasAlertaPrevio
    FROM DocumentosEmpleado DE
    INNER JOIN Empleados E ON E.idEmpleado = DE.idEmpleado
    INNER JOIN CatDocumentos CD ON CD.IdDocumento = DE.IdDocumento
    LEFT JOIN CatPuestos P ON P.idPuesto = E.idPuesto
    LEFT JOIN CatAreas A ON A.idArea = P.idArea
    LEFT JOIN CatSites S ON S.idSite = E.idSite
    WHERE E.idEmpresa = ${companyId}
      AND E.activo = 1
      AND CD.requiereVencimiento = 1
      AND DE.fechaVencimiento IS NOT NULL
  `;

    let resultado = rows.map((r) => ({
      idDocumentoEmpleado: r.idDocumentoEmpleado,
      idEmpleado: r.idEmpleado,
      nombreCompleto: [r.nombre, r.primerApellido, r.segundoApellido].filter(Boolean).join(' '),
      puesto: r.NombrePuesto,
      idPuesto: r.idPuesto,
      area: r.areaNombre,
      idArea: r.idArea,
      site: r.siteNombre,
      idSite: r.idSite,
      documento: r.documentoNombre,
      fechaVencimiento: r.fechaVencimiento,
      fechaEmision: r.fechaEmision,
      estatusVigencia: DigitalFilesQueries.calcularEstatusVigencia(r.fechaVencimiento, r.diasAlertaPrevio),
    }));

    if (filtros.idArea) {
      resultado = resultado.filter((d) => d.idArea === filtros.idArea);
    }
    if (filtros.idSite) {
      resultado = resultado.filter((d) => d.idSite === filtros.idSite);
    }
    if (filtros.idPuesto) {
      resultado = resultado.filter((d) => d.idPuesto === filtros.idPuesto);
    }
    if (filtros.fechaDesde) {
      resultado = resultado.filter((d) => d.fechaVencimiento && new Date(d.fechaVencimiento) >= new Date(filtros.fechaDesde!));
    }
    if (filtros.fechaHasta) {
      resultado = resultado.filter((d) => d.fechaVencimiento && new Date(d.fechaVencimiento) <= new Date(filtros.fechaHasta!));
    }

    // KPIs sobre el resultado ya filtrado (área/site/puesto/fecha), pero antes del filtro de estado
    const kpis = {
      vigente: resultado.filter((d) => d.estatusVigencia === 'vigente').length,
      por_vencer: resultado.filter((d) => d.estatusVigencia === 'por_vencer').length,
      vencido: resultado.filter((d) => d.estatusVigencia === 'vencido').length,
    };

    if (filtros.estado) {
      resultado = resultado.filter((d) => d.estatusVigencia === filtros.estado);
    }

    return { data: resultado, kpis };
  }


  // ─────────────────────────────────────────────────────────────
  // GET .../digital-files/:employeeId/download-history
  // ─────────────────────────────────────────────────────────────
  async getDownloadHistory(employeeId: number, user: ActiveUserDto) {
    if (!user.idTenant) {
      throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
    }



    const historial = await this.prisma.$queryRaw <
      { idDescarga: number; usuario: string; motivo: string; fecha: Date }[]
    >`
      SELECT idDescarga, usuarioRegistro AS usuario, motivo, fechaDescarga AS fecha
      FROM HistorialDescargasExpediente
      WHERE idCandidato = ${employeeId} AND idTenant = ${user.idTenant}
      ORDER BY fechaDescarga DESC;
    `;

    return {
      success: true,
      historial: historial.map((h) => ({
        idDescarga: h.idDescarga,
        usuario: h.usuario,
        motivo: h.motivo,
        fecha: h.fecha ? h.fecha.toISOString().slice(0, 16).replace('T', ' ') : '',
      })),
    };
  }

  // ─────────────────────────────────────────────────────────────
  // POST .../digital-files/:employeeId/download-zip
  // Genera y regresa el ZIP con todos los documentos del empleado.
  // Solo permitido si el expediente está completo (idEstatus = 4).
  // ─────────────────────────────────────────────────────────────
  async downloadExpedienteZip(employeeId: number, motivo: string, user: ActiveUserDto): Promise<Buffer> {
    if (!user.idTenant) {
      throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
    }


    if (!motivo || !motivo.trim()) {
      throw new BadRequestException('Debes ingresar un motivo de descarga.');
    }

    const expediente = await this.prisma.expedientes.findFirst({
      where: { idEmpleado: employeeId, idTenant: user.idTenant },
      orderBy: { idExpediente: 'desc' },
    });

    if (!expediente || expediente.idEstatus !== 4) {
      throw new ForbiddenException('El expediente no está completo, no se puede descargar todavía.');
    }

    await this.prisma.$executeRaw`
      INSERT INTO HistorialDescargasExpediente (idCandidato, idTenant, usuarioRegistro, motivo)
      VALUES (${employeeId}, ${user.idTenant}, ${user.username}, ${motivo});
    `;

    const documentos = await this.prisma.documentosEmpleado.findMany({
      where: { idEmpleado: employeeId, idTenant: user.idTenant },
      select: { rutaArchivo: true },
    });

    if (documentos.length === 0) {
      throw new NotFoundException('No hay documentos para este empleado.');
    }

    const zip = new JSZip();
    for (const doc of documentos) {
      if (!doc.rutaArchivo) continue;
      const rutaRelativa = doc.rutaArchivo.replace('/media/', '').replace(/\\/g, '/');
      const rutaAbsoluta = path.join(this.mediaRoot, rutaRelativa);
      if (fs.existsSync(rutaAbsoluta)) {
        zip.file(path.basename(rutaAbsoluta), fs.readFileSync(rutaAbsoluta));
      }
    }

    return zip.generateAsync({ type: 'nodebuffer' });
  }

  // ─────────────────────────────────────────────────────────────
  // POST .../digital-files/employee-link
  // Da de alta un nuevo empleado directamente (sin pasar por
  // postulación/vacante) y le envía el link para subir su
  // documentación e información.
  // ─────────────────────────────────────────────────────────────
  async createExpedienteAndLink(
    expedienteJsonRaw: string,
    files: Array<Express.Multer.File>,
    activeUser: ActiveUserDto,
    companyId: number,
  ) {
    if (!activeUser.idTenant) throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
    if (!expedienteJsonRaw) throw new BadRequestException('Faltan los datos del expediente');

    let data: any;
    try {
      data = JSON.parse(expedienteJsonRaw);
    } catch (e) {
      throw new BadRequestException('Formato JSON inválido en expediente_json');
    }

    const requiredFields = [
      'nombre', 'apellido1', 'curp',
      'idPuesto', 'idJefeInmediato', 'idSite', 'idModalidad',
    ];
    const faltantes = requiredFields.filter((f) => data[f] === undefined || data[f] === null || data[f] === '');
    if (faltantes.length > 0) throw new BadRequestException(`Faltan los siguientes campos: ${faltantes.join(', ')}`);

    // CURP sin espacios ni caracteres invisibles y con formato válido (evita guardar CURP incompletas, p. ej. al pegarlas)
    const curpNormalizada = normalizarCurp(data.curp);
    if (!esCurpValida(curpNormalizada)) {
      throw new BadRequestException(`La CURP "${curpNormalizada}" no tiene un formato válido. Debe tener 18 caracteres.`);
    }

    // 1) Misma empresa + inactivo -> debe ir por flujo de reingreso
    const empleadoMismaEmpresa = await this.prisma.empleados.findFirst({
      where: {
        curp: curpNormalizada,
        idEmpresa: companyId,
        idTenant: activeUser.idTenant,
      },
      select: { idEmpleado: true, activo: true },
    });

    if (empleadoMismaEmpresa && !empleadoMismaEmpresa.activo) {
      throw new BadRequestException({
        code: 'INACTIVE_EMPLOYEE_EXISTS',
        detail: { existingEmployeeId: empleadoMismaEmpresa.idEmpleado },
        message: 'Ya existe un registro con esta CURP en la empresa, pero se encuentra inactivo. Debes procesarlo como un reingreso en lugar de un alta nueva.',
      });
    }

    if (empleadoMismaEmpresa && empleadoMismaEmpresa.activo) {
      throw new BadRequestException({
        code: 'ACTIVE_EMPLOYEE_EXISTS_SAME_COMPANY',
        detail: { existingEmployeeId: empleadoMismaEmpresa.idEmpleado },
        message: 'Ya existe un empleado activo con esta CURP en esta empresa.',
      });
    }

    // 2) Otra empresa + activo -> bloquear cambio sin baja previa
    const activoEnOtraEmpresa = await this.prisma.empleados.findFirst({
      where: {
        curp: curpNormalizada,
        idTenant: activeUser.idTenant,
        activo: true,
        NOT: { idEmpresa: companyId },
      },
      select: { idEmpleado: true, idEmpresa: true },
    });

    if (activoEnOtraEmpresa) {
      throw new BadRequestException({
        code: 'ACTIVE_EMPLOYEE_IN_OTHER_COMPANY',
        detail: {
          existingEmployeeId: activoEnOtraEmpresa.idEmpleado,
          idEmpresa: activoEnOtraEmpresa.idEmpresa,
        },
        message: 'El empleado tiene un registro activo en otra empresa. Debes darle de baja ahí antes de darlo de alta aquí.',
      });
    }

    // Aseguramos que los horarios incluyan la modalidad de asistencia diaria
    const formattedSchedules = Array.isArray(data.schedules)
      ? data.schedules.map((s: any) => ({
        dia: s.dia,
        horaEntrada: s.horaEntrada,
        horaSalida: s.horaSalida,
        modalidad: s.modalidad ? String(s.modalidad).toUpperCase() : 'PRESENCIAL',
      }))
      : [];

    const result = await generateEmployeeAndLink(
      {
        jwtService: this.jwtService,
        frontUrl: this.configService.get<string>('FRONT_URL') || '',
        nombre: data.nombre,
        apellido1: data.apellido1,
        apellido2: data.apellido2 || '',
        curp: curpNormalizada,
        correo: data.correo,
        telefono: data.telefono,
        numeroEmpleado: data.numeroEmpleado ? String(data.numeroEmpleado).trim() : null,
        fechaIngreso: data.fechaIngreso || new Date().toISOString().split('T')[0],
        idPuesto: Number(data.idPuesto),
        idUsuario: activeUser.uuid,
        idCampania: data.idCampania ? Number(data.idCampania) : null,
        idEmpresa: companyId,
        idTenant: activeUser.idTenant,
        idJefeInmediato: Number(data.idJefeInmediato),
        idSite: Number(data.idSite),
        idModalidad: Number(data.idModalidad),
        schedules: formattedSchedules,
        additionalDocuments: data.additionalDocuments ?? [],
      },
      files ?? [],
      this.prisma,
      this.notifications.notify.bind(this.notifications),
    );

    emitirHecho(this.eventos, COMMS_EVENTO_EMPLEADO, {
      tipo: 'ALTA',
      idTenant: activeUser.idTenant,
      idEmpresa: companyId,
      idEmpleado: result.idEmpleado,
    });

    await this.employeeService.syncAllPendingToArtemis(activeUser, companyId)

    return {
      success: true,
      message: 'Expediente creado correctamente. Se envió el enlace de documentación al empleado.',
      ...result,
    };
  }

  // ─────────────────────────────────────────────────────────────
  // POST .../digital-files/:employeeId/resend-credentials
  // Regenera el link de acceso (JWT nuevo de 30 días) y reenvía
  // el correo de documentación al empleado. Se usa cuando el link
  // original ya expiró y el empleado no puede volver a entrar.
  // ─────────────────────────────────────────────────────────────
  async resendCredentials(employeeId: number, user: ActiveUserDto) {
    if (!user.idTenant) {
      throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
    }
    const empleado = await this.prisma.empleados.findUnique({
      where: { idEmpleado: employeeId },
      select: { nombre: true, primerApellido: true, segundoApellido: true, correo: true, telefonoMovil: true, idTenant: true },
    });

    if (!empleado) throw new NotFoundException('Empleado no encontrado.');
    if (empleado.idTenant !== null && empleado.idTenant !== user.idTenant) {
      throw new NotFoundException('Empleado no encontrado.');
    }
    if (!empleado.correo) throw new BadRequestException('El empleado no tiene un correo registrado.');

    // Traemos el puesto del empleado para saber qué documentos le corresponden
    const expediente = await this.prisma.expedientes.findFirst({
      where: { idEmpleado: employeeId, idTenant: user.idTenant },
      select: { idPuesto: true },
    });

    const documentos = expediente?.idPuesto
      ? await this.getDocumentsByPosition(expediente.idPuesto, employeeId)
      : [];

    const frontUrl = this.configService.get<string>('FRONT_URL') || '';
    const token = this.jwtService.sign({ employee_id: employeeId }, { expiresIn: '30d' });
    const uploadLink = `${frontUrl}upload-information/${token}`;

    await this.prisma.$executeRaw`
    UPDATE Empleados
    SET uploadLink = ${uploadLink}, token = ${token}
    WHERE idEmpleado = ${employeeId};
  `;

    await this.notifications.notify({
      userUuid: String(employeeId),
      notificationTypeCode: 'LINK_CREATED',
      to: empleado.correo,
      phone: empleado.telefonoMovil || undefined,
      subject: '📎 Documentación requerida para tu postulación',
      context: {
        nombre: [empleado.nombre, empleado.primerApellido, empleado.segundoApellido].filter(Boolean).join(' '),
        documentos,
        link: uploadLink,
        docs_empresa: [],
      },
    });

    return { success: true, message: 'Link de acceso regenerado y correo reenviado correctamente.' };
  }

  // ─────────────────────────────────────────────────────────────
  // GENERAR PLANTILLA EXCEL CON CATÁLOGOS DINÁMICOS Y HORARIOS
  // ─────────────────────────────────────────────────────────────
  async generateBulkTemplate(companyId: number, user: ActiveUserDto): Promise<Buffer> {
    if (!user.idTenant) throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');

    // Consultamos puestos y sites activos de la empresa
    const [puestos, sites] = await Promise.all([
      this.prisma.catPuestos.findMany({
        where: { idEmpresa: companyId, idTenant: user.idTenant, Activo: true, aprobada: true, pendiente: false },
        select: { idPuesto: true, NombrePuesto: true, idModalidad: true },
        orderBy: { NombrePuesto: 'asc' },
      }),
      this.prisma.catSites.findMany({
        where: { idEmpresa: companyId, idTenant: user.idTenant, Activo: true },
        select: { idSite: true, Descripcion: true },
        orderBy: { Descripcion: 'asc' },
      }),
    ]);

    if (!puestos.length) throw new BadRequestException('No hay puestos activos registrados para esta empresa.');

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Talent Core';
    workbook.created = new Date();

    // ── Hoja 2: Catálogos (Referencia para dropdowns) ──
    const catSheet = workbook.addWorksheet('Catalogos');
    catSheet.state = 'veryHidden';

    catSheet.getCell('A1').value = 'Puestos';
    puestos.forEach((p, idx) => {
      catSheet.getCell(`A${idx + 2}`).value = p.NombrePuesto;
    });

    catSheet.getCell('B1').value = 'Sites';
    sites.forEach((s, idx) => {
      catSheet.getCell(`B${idx + 2}`).value = s.Descripcion;
    });

    // ── Hoja 1: Expedientes ──
    const mainSheet = workbook.addWorksheet('Expedientes');

    mainSheet.columns = [
      { header: 'Nombre *', key: 'nombre', width: 20 },
      { header: 'Primer Apellido *', key: 'apellido1', width: 20 },
      { header: 'Segundo Apellido', key: 'apellido2', width: 20 },
      { header: 'CURP *', key: 'curp', width: 22 },
      // Campos opcionales
      { header: 'RFC (Opcional)', key: 'rfc', width: 18 },
      { header: 'Número de Seguridad Social - NSS (Opcional)', key: 'nss', width: 38 },
      { header: 'Nombre del Banco (Opcional)', key: 'banco', width: 26 },
      { header: 'Cuenta Bancaria (Opcional)', key: 'cuentaBancaria', width: 26 },
      { header: 'Correo Electrónico (Opcional)', key: 'correo', width: 30 },
      { header: 'Teléfono Móvil (Opcional)', key: 'telefono', width: 24 },
      { header: 'Puesto *', key: 'puesto', width: 32 },
      { header: 'Ubicación / Site *', key: 'site', width: 24 },
      { header: 'Número de Empleado (Opcional)', key: 'numeroEmpleado', width: 28 },
      { header: 'Fecha de Ingreso (YYYY-MM-DD)', key: 'fechaIngreso', width: 28 },
      // Columnas dinámicas de horario por día
      { header: 'Lunes (ej. 09:00 - 18:00)', key: 'lunes', width: 24 },
      { header: 'Martes (ej. 09:00 - 18:00)', key: 'martes', width: 24 },
      { header: 'Miércoles (ej. 08:00 - 17:00)', key: 'miercoles', width: 24 },
      { header: 'Jueves (ej. 08:00 - 17:00)', key: 'jueves', width: 24 },
      { header: 'Viernes (ej. 14:00 - 20:00)', key: 'viernes', width: 24 },
      { header: 'Sábado (Opcional)', key: 'sabado', width: 22 },
      { header: 'Domingo (Opcional)', key: 'domingo', width: 22 },
    ];

    // Estilo para la fila de encabezados
    const headerRow = mainSheet.getRow(1);
    headerRow.height = 30;
    headerRow.eachCell((cell, colNumber) => {
      const isScheduleCol = colNumber >= 11;
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        // Encabezados de horario con tono distinguido (Slate/Azul marino petróleo)
        fgColor: { argb: isScheduleCol ? 'FF0F172A' : 'FF1E293B' },
      };
      cell.font = {
        name: 'Calibri',
        size: 11,
        bold: true,
        color: { argb: 'FFFFFFFF' },
      };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    });

    // Fila 2: Ejemplo 1 - Horario fijo lunes a viernes
    const sampleRow1 = mainSheet.addRow({
      nombre: 'Juan Carlos',
      apellido1: 'Pérez',
      apellido2: 'García',
      curp: 'PEGC850101HDFRRN09',
      rfc: 'PEGC850101ABC',
      nss: '12345678901',
      banco: 'BBVA',
      cuentaBancaria: '012345678901234567',
      correo: 'juan.perez@ejemplo.com',
      telefono: '5512345678',
      puesto: puestos[0]?.NombrePuesto || '',
      site: sites[0]?.Descripcion || '',
      numeroEmpleado: 'EMP-001',
      fechaIngreso: new Date().toISOString().split('T')[0],
      lunes: '09:00 - 18:00',
      martes: '09:00 - 18:00',
      miercoles: '09:00 - 18:00',
      jueves: '09:00 - 18:00',
      viernes: '09:00 - 18:00',
      sabado: '',
      domingo: '',
    });

    sampleRow1.font = {
      italic: true,
      color: { argb: 'FF64748B' },
    };

    // Fila 3: Ejemplo 2 - Horario variado/dinámico por día
    const sampleRow2 = mainSheet.addRow({
      nombre: 'María Elena',
      apellido1: 'López',
      apellido2: 'Hernández',
      curp: 'LOHM920315MDFRRN01',
      rfc: 'LOHM920315XYZ',
      nss: '98765432109',
      banco: 'Santander',
      cuentaBancaria: '123456789012345678',
      correo: 'maria.lopez@ejemplo.com',
      telefono: '5598765432',
      puesto: puestos[0]?.NombrePuesto || '',
      site: sites[0]?.Descripcion || '',
      numeroEmpleado: 'EMP-002',
      fechaIngreso: new Date().toISOString().split('T')[0],
      lunes: '09:00 - 18:00',
      martes: '09:00 - 18:00',
      miercoles: '08:00 - 17:00',
      jueves: '08:00 - 17:00',
      viernes: '14:00 - 20:00',
      sabado: '',
      domingo: '',
    });

    sampleRow2.font = {
      italic: true,
      color: { argb: 'FF64748B' },
    };

    // Validaciones de lista desplegable (filas 2 a 500)
    const totalPuestos = puestos.length;
    const totalSites = sites.length;

    for (let row = 2; row <= 500; row++) {
      if (totalPuestos > 0) {
        mainSheet.getCell(`K${row}`).dataValidation = {
          type: 'list',
          allowBlank: false,
          formulae: [`Catalogos!$A$2:$A$${totalPuestos + 1}`],
          showErrorMessage: true,
          errorTitle: 'Puesto inválido',
          error: 'Por favor selecciona un puesto válido de la lista.',
        };
      }

      if (totalSites > 0) {
        mainSheet.getCell(`L${row}`).dataValidation = {
          type: 'list',
          allowBlank: false,
          formulae: [`Catalogos!$B$2:$B$${totalSites + 1}`],
          showErrorMessage: true,
          errorTitle: 'Site inválido',
          error: 'Por favor selecciona un site válido de la lista.',
        };
      }
    }

    const uint8Array = await workbook.xlsx.writeBuffer();
    return Buffer.from(uint8Array);
  }

  // ─────────────────────────────────────────────────────────────
  // PROCESAR ARCHIVO EXCEL CARGADO
  // ─────────────────────────────────────────────────────────────
  async processBulkExpedientes(
    user: ActiveUserDto,
    companyId: number,
    file: Express.Multer.File,
  ) {
    if (!user.idTenant) throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
    if (!file) throw new BadRequestException('Se requiere adjuntar un archivo Excel para la carga masiva.');

    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(file.buffer as any);
    } catch {
      throw new BadRequestException('El archivo subido no es un archivo Excel válido o está dañado.');
    }

    const sheet = workbook.getWorksheet('Expedientes') || workbook.worksheets[0];
    if (!sheet) throw new BadRequestException('El archivo Excel no contiene hojas de trabajo.');

    // Obtenemos catálogos para mapear nombres a IDs
    const [puestos, sites, modalidades] = await Promise.all([
      this.prisma.catPuestos.findMany({
        where: { idEmpresa: companyId, idTenant: user.idTenant, Activo: true },
        select: { idPuesto: true, NombrePuesto: true, idModalidad: true },
      }),
      this.prisma.catSites.findMany({
        where: { idEmpresa: companyId, idTenant: user.idTenant, Activo: true },
        select: { idSite: true, Descripcion: true },
      }),
      this.prisma.catModalidad.findMany({
        where: { Activo: true },
        select: { idModalidad: true, Descripcion: true },
      }),
    ]);

    const puestosMap = new Map<string, typeof puestos[0]>();
    puestos.forEach((p) => puestosMap.set(p.NombrePuesto?.toLowerCase().trim() || '', p));

    const sitesMap = new Map<string, number>();
    sites.forEach((s) => sitesMap.set(s.Descripcion?.toLowerCase().trim() || '', s.idSite));

    const modalidadMap = new Map<number, string>();
    modalidades.forEach((m) => {
      modalidadMap.set(m.idModalidad, m.Descripcion?.toUpperCase().trim() || '');
    });

    const errors: { row: number; error: string }[] = [];
    let successCount = 0;
    let totalProcessed = 0;

    const curpRegex = /^[A-Z]{4}\d{6}[HM][A-Z]{5}[A-Z\d]\d$/i;
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    // Recorremos las filas omitiendo el header (fila 1)
    const rowCount = sheet.rowCount;

    for (let rowNumber = 2; rowNumber <= rowCount; rowNumber++) {
      const row = sheet.getRow(rowNumber);


      const rawNombre = row.getCell(1).text?.trim();
      const rawApellido1 = row.getCell(2).text?.trim();
      const rawApellido2 = row.getCell(3).text?.trim() || '';
      const rawCurp = normalizarCurp(row.getCell(4).text);
      // Datos opcionales
      const rawRfc = row.getCell(5).text?.trim().toUpperCase() || null;
      const rawNss = row.getCell(6).text?.trim() || null;
      const rawBanco = row.getCell(7).text?.trim() || null;
      const rawCuentaBancaria = row.getCell(8).text?.trim() || null;
      const rawCorreo = row.getCell(9).text?.trim().toLowerCase() || null;
      const rawTelefono = row.getCell(10).text?.trim() || null;
      // Puesto y ubicación
      const rawPuesto = row.getCell(11).text?.trim();
      const rawSite = row.getCell(12).text?.trim();
      const rawNumeroEmpleado = row.getCell(13).text?.trim() || null;
      let rawFechaIngreso = row.getCell(14).text?.trim();

      // Horarios: columnas 15 a 21
      const rawDays: { dia: string; value: string }[] = [
        { dia: 'LUNES', value: row.getCell(15).text?.trim() || '' },
        { dia: 'MARTES', value: row.getCell(16).text?.trim() || '' },
        { dia: 'MIERCOLES', value: row.getCell(17).text?.trim() || '' },
        { dia: 'JUEVES', value: row.getCell(18).text?.trim() || '' },
        { dia: 'VIERNES', value: row.getCell(19).text?.trim() || '' },
        { dia: 'SABADO', value: row.getCell(20).text?.trim() || '' },
        { dia: 'DOMINGO', value: row.getCell(21).text?.trim() || '' },
      ];

      // Si la fila está completamente en blanco, la omitimos
      if (!rawNombre && !rawApellido1 && !rawCurp && !rawCorreo) {
        continue;
      }

      totalProcessed++;

      // Validaciones básicas de campos obligatorios
      if (!rawNombre) {
        errors.push({ row: rowNumber, error: 'El nombre es obligatorio.' });
        continue;
      }
      if (!rawApellido1) {
        errors.push({ row: rowNumber, error: 'El primer apellido es obligatorio.' });
        continue;
      }
      if (!rawCurp) {
        errors.push({ row: rowNumber, error: 'La CURP es obligatoria.' });
        continue;
      }
      if (!curpRegex.test(rawCurp)) {
        errors.push({ row: rowNumber, error: `La CURP "${rawCurp}" no tiene un formato válido.` });
        continue;
      }
      // El correo solamente se valida cuando tiene información
      if (rawCorreo && !emailRegex.test(rawCorreo)) {
        errors.push({ row: rowNumber, error: `El correo "${rawCorreo}" no tiene un formato válido.` });
        continue;
      }

      // Validar Puesto
      const puestoObj = puestosMap.get((rawPuesto || '').toLowerCase().trim());
      if (!puestoObj) {
        errors.push({ row: rowNumber, error: `El puesto "${rawPuesto}" no existe o no está activo en la empresa.` });
        continue;
      }

      // Validar Site
      const idSite = sitesMap.get((rawSite || '').toLowerCase().trim());
      if (!idSite) {
        errors.push({ row: rowNumber, error: `La ubicación / site "${rawSite}" no existe o no está activa.` });
        continue;
      }

      // Formatear Fecha de Ingreso (fallback a hoy si está vacía o inválida)
      if (!rawFechaIngreso || isNaN(Date.parse(rawFechaIngreso))) {
        rawFechaIngreso = new Date().toISOString().split('T')[0];
      } else {
        rawFechaIngreso = new Date(rawFechaIngreso).toISOString().split('T')[0];
      }

      // Verificar que el empleado no exista ya por CURP
      const exists = await this.prisma.empleados.findFirst({
        where: { curp: rawCurp },
        select: { idEmpleado: true },
      });
      if (exists) {
        errors.push({ row: rowNumber, error: `La CURP ${rawCurp} ya está registrada en el sistema.` });
        continue;
      }

      // ── CONSTRUCCIÓN DE HORARIOS (DINÁMICOS O FALLBACK) ──
      let formattedSchedules: {
        dia: string;
        horaEntrada: string;
        horaSalida: string;
        modalidad: string;
      }[] = [];

      // 1. Intentar armar los horarios desde las columnas del Excel
      for (const dayItem of rawDays) {
        if (dayItem.value) {
          const parsed = parseTimeRange(dayItem.value);
          if (parsed) {
            formattedSchedules.push({
              dia: dayItem.dia,
              horaEntrada: parsed.horaEntrada,
              horaSalida: parsed.horaSalida,
              modalidad: 'PRESENCIAL', // Modalidad por defecto solicitada
            });
          }
        }
      }

      // 2. Si el usuario NO especificó horarios en el Excel, recurrimos al puesto o estándar
      if (formattedSchedules.length === 0) {
        const scheduleConfig = await this.prisma.horariosPuesto.findMany({
          where: { idPuesto: puestoObj.idPuesto },
        });

        if (scheduleConfig.length > 0) {
          formattedSchedules = scheduleConfig
            .filter((h) => Boolean(h.DiaSemana))
            .map((h) => ({
              dia: String(h.DiaSemana).trim(),
              horaEntrada: h.HoraEntrada ? String(h.HoraEntrada).substring(0, 5) : '09:00',
              horaSalida: h.HoraSalida ? String(h.HoraSalida).substring(0, 5) : '18:00',
              modalidad: 'PRESENCIAL',
            }));
        }

        // 3. Si el puesto tampoco tiene horarios configurados, estándar de Lunes a Viernes
        if (formattedSchedules.length === 0) {
          const diasSemana = ['LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES'];
          formattedSchedules = diasSemana.map((dia) => ({
            dia,
            horaEntrada: '09:00',
            horaSalida: '18:00',
            modalidad: 'PRESENCIAL',
          }));
        }
      }

      try {
        // 1. Crear el expediente del empleado y envía el link personal
        await generateEmployeeAndLink(
          {
            jwtService: this.jwtService,
            frontUrl: this.configService.get<string>('FRONT_URL') || '',
            nombre: rawNombre,
            apellido1: rawApellido1,
            apellido2: rawApellido2,
            curp: rawCurp,
            correo: rawCorreo,
            telefono: rawTelefono,
            numeroEmpleado: rawNumeroEmpleado,
            fechaIngreso: rawFechaIngreso,
            idPuesto: puestoObj.idPuesto,
            idUsuario: user.uuid,
            idCampania: null,
            idEmpresa: companyId,
            idTenant: user.idTenant,
            idJefeInmediato: null,
            idSite: idSite,
            idModalidad: puestoObj.idModalidad || 1,
            schedules: formattedSchedules,
            additionalDocuments: [],
          },
          [],
          this.prisma,
          this.notifications.notify.bind(this.notifications),
        );

        // 2. Recuperar el empleado recién creado
        const empleadoCreado = await this.prisma.empleados.findFirst({
          where: {
            curp: rawCurp,
            idTenant: user.idTenant,
            idEmpresa: companyId,
          },
          select: {
            idEmpleado: true,
          },
        });

        if (!empleadoCreado) {
          throw new Error('El expediente fue generado, pero no se pudo recuperar el empleado para guardar sus datos adicionales.');
        }

        const idEmpleado = empleadoCreado.idEmpleado;

        emitirHecho(this.eventos, COMMS_EVENTO_EMPLEADO, {
          tipo: 'ALTA',
          idTenant: user.idTenant,
          idEmpresa: companyId,
          idEmpleado,
        });

        // 3. Actualizar RFC y número de seguridad social
        await this.prisma.empleados.update({
          where: {
            idEmpleado,
          },
          data: {
            rfc: rawRfc,
            numeroSeguroSocial: rawNss,
          },
        });

        // 4. Guardar información bancaria solamente si existe
        if (rawBanco || rawCuentaBancaria) {
          await this.prisma.datosBancarios.upsert({
            where: {
              idEmpleado,
            },
            create: {
              idEmpleado,
              banco: rawBanco,
              cuentaBancaria: rawCuentaBancaria,
            },
            update: {
              banco: rawBanco,
              cuentaBancaria: rawCuentaBancaria,
            },
          });
        }

        successCount++;
      } catch (err: any) {
        errors.push({
          row: rowNumber,
          error: err?.message || 'Error inesperado al generar el expediente.',
        });
      }
    }

    await this.employeeService.syncAllPendingToArtemis(user, companyId)

    return {
      success: true,
      message: `Carga masiva completada: ${successCount} expedientes creados exitosamente.`,
      successCount,
      totalProcessed,
      errors,
    };
  }

  // ─────────────────────────────────────────────────────────────
  // GENERAR PLANTILLA EXCEL PARA ACTUALIZACIÓN MASIVA DE EXPEDIENTES
  // ─────────────────────────────────────────────────────────────

  async generateBulkUpdateTemplate(
    companyId: number,
    user: ActiveUserDto
  ): Promise<Buffer> {

    if (!user.idTenant) {
      throw new InternalServerErrorException(
        'El usuario no tiene un tenant asignado.'
      );
    }

    // ── 1. Obtener empleados activos de la empresa ──

    const empleados = await this.prisma.empleados.findMany({
      where: {
        idTenant: user.idTenant,
        idEmpresa: companyId,
        activo: true,
      },
      select: {
        idEmpleado: true,
        numeroEmpleado: true,
        idPuesto: true,
        idSite: true,
        nombre: true,
        primerApellido: true,
        segundoApellido: true,
        numeroSeguroSocial: true,
        idEstadoCivil: true,
        fechaNacimiento: true,
        fechaIngreso: true,
        curp: true,
        rfc: true,
        correo: true,
        telefonoMovil: true,
        telefonoLocal: true,
        idNivelEstudios: true,
        idGenero: true,
      },
      orderBy: [
        { primerApellido: 'asc' },
        { segundoApellido: 'asc' },
        { nombre: 'asc' },
      ],
    });

    if (!empleados.length) {
      throw new BadRequestException(
        'No hay empleados activos registrados para esta empresa.'
      );
    }

    const empleadoIds = empleados.map(e => e.idEmpleado);

    // ── 2. Obtener información complementaria y catálogos ──

    const [
      domicilios,
      datosBancarios,
      lugaresNacimiento,
      generos,
      estadosCiviles,
      escolaridades,
      puestos,
      sites,
      identificadoresExternos,
    ] = await Promise.all([

      this.prisma.domicilioEmpleado.findMany({
        where: {
          idEmpleado: { in: empleadoIds },
        },
      }),

      this.prisma.datosBancarios.findMany({
        where: {
          idEmpleado: { in: empleadoIds },
        },
      }),

      this.prisma.lugarNacimiento.findMany({
        where: {
          idEmpleado: { in: empleadoIds },
        },
      }),

      // Catálogo de género
      this.prisma.catGenero.findMany({
        where: {
          Activo: true,
        },
        orderBy: {
          Descripcion: 'asc',
        },
      }),

      // Catálogo de estado civil
      this.prisma.catEstadoCivil.findMany({
        where: {
          Activo: true,
        },
        orderBy: {
          Descripcion: 'asc',
        },
      }),

      // Catálogo de escolaridad
      this.prisma.catEscolaridad.findMany({
        where: {
          Activo: true,
        },
        orderBy: {
          Descripcion: 'asc',
        },
      }),

      // Catálogo completo de puestos de la empresa
      this.prisma.catPuestos.findMany({
        where: {
          idEmpresa: companyId,
          idTenant: user.idTenant,
          Activo: true,
          aprobada: true,
          pendiente: false,
        },
        select: {
          idPuesto: true,
          NombrePuesto: true,
        },
        orderBy: {
          NombrePuesto: 'asc',
        },
      }),

      // Catálogo completo de ubicaciones de la empresa
      this.prisma.catSites.findMany({
        where: {
          idEmpresa: companyId,
          idTenant: user.idTenant,
          Activo: true,
        },
        select: {
          idSite: true,
          Descripcion: true,
        },
        orderBy: {
          Descripcion: 'asc',
        },
      }),

      // Identificadores externos de los empleados
      this.prisma.empleadoIdentificadoresExternos.findMany({
        where: {
          idTenant: user.idTenant,
          idEmpleado: {
            in: empleadoIds,
          },
          activo: true,
        },
        select: {
          idIdentificadorExterno: true,
          idEmpleado: true,
          sistemaOrigen: true,
          empresaOrigen: true,
          tipoIdentificador: true,
          identificador: true,
        },
        orderBy: {
          idIdentificadorExterno: 'asc',
        },
      }),
    ]);

    // ── 3. Crear mapas para relacionar información ──

    const domicilioMap = new Map(
      domicilios.map(d => [d.idEmpleado, d])
    );

    const bancarioMap = new Map(
      datosBancarios.map(d => [d.idEmpleado, d])
    );

    const nacimientoMap = new Map(
      lugaresNacimiento.map(d => [d.idEmpleado, d])
    );

    const generoMap = new Map(
      generos.map(g => [g.idGenero, g.Descripcion])
    );

    const estadoCivilMap = new Map(
      estadosCiviles.map(e => [e.idEstadoCivil, e.Descripcion])
    );

    const escolaridadMap = new Map(
      escolaridades.map(e => [e.idNivelEstudios, e.Descripcion])
    );

    const puestoMap = new Map(
      puestos.map(p => [p.idPuesto, p.NombrePuesto])
    );

    const siteMap = new Map(
      sites.map(s => [s.idSite, s.Descripcion])
    );

    // Relacionar identificadores externos por empleado.
    // Se conserva el primer registro activo de cada empleado.
    const identificadorExternoMap = new Map(
      identificadoresExternos.map(identificador => [
        identificador.idEmpleado,
        identificador,
      ])
    );

    // ── 4. Crear workbook ──
    const workbook = new ExcelJS.Workbook();

    workbook.creator = 'Talent Core';
    workbook.created = new Date();

    // ── 5. Hoja de instrucciones ──
    const instructionsSheet = workbook.addWorksheet('Instrucciones');

    instructionsSheet.columns = [{ width: 115 }];

    instructionsSheet.addRow([
      'ACTUALIZACIÓN MASIVA DE EXPEDIENTES'
    ]);

    instructionsSheet.addRow([]);
    instructionsSheet.addRow([
      '1. Este archivo contiene empleados existentes de la empresa seleccionada.'
    ]);
    instructionsSheet.addRow([
      '2. Completa únicamente los campos que se encuentren pendientes de información.'
    ]);
    instructionsSheet.addRow([
      '3. No modifiques los datos de identificación de los empleados.'
    ]);
    instructionsSheet.addRow([
      '4. No elimines ni agregues filas.'
    ]);
    instructionsSheet.addRow([
      '5. Las celdas vacías se considerarán campos sin información y no deberán sobrescribir datos existentes.'
    ]);
    instructionsSheet.addRow([
      '6. Las fechas deben conservar el formato YYYY-MM-DD.'
    ]);
    instructionsSheet.addRow([
      '7. El identificador interno del empleado se encuentra en una columna oculta.'
    ]);
    instructionsSheet.addRow([
      '8. Los campos Género, Estado Civil, Escolaridad, Puesto y Ubicación deben seleccionarse de las listas desplegables.'
    ]);
    instructionsSheet.addRow([
      '9. No escribas manualmente valores en los campos que tienen listas desplegables.'
    ]);
    instructionsSheet.addRow([
      '10. Los campos Sistema de Origen, Empresa de Origen e Identificador corresponden al identificador del empleado en el sistema de nómina.'
    ]);

    instructionsSheet.getRow(1).font = {
      bold: true,
      size: 16,
      color: { argb: 'FF1E293B' },
    };

    instructionsSheet.getColumn(1).alignment = {
      vertical: 'middle',
      wrapText: true,
    };

    instructionsSheet.getRow(1).height = 30;

    // ── 6. Hoja de catálogos ──

    const catalogsSheet = workbook.addWorksheet('Catalogos');

    catalogsSheet.columns = [
      { header: 'Género', key: 'genero', width: 25 },
      { header: 'Estado Civil', key: 'estadoCivil', width: 25 },
      { header: 'Escolaridad', key: 'escolaridad', width: 30 },
      { header: 'Puesto', key: 'puesto', width: 40 },
      { header: 'Ubicación', key: 'site', width: 35 },
    ];

    const catalogsHeader = catalogsSheet.getRow(1);

    catalogsHeader.height = 30;

    catalogsHeader.eachCell(cell => {
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF1E293B' },
      };

      cell.font = {
        bold: true,
        color: { argb: 'FFFFFFFF' },
      };

      cell.alignment = {
        vertical: 'middle',
        horizontal: 'center',
      };
    });

    // Agregar opciones de los catálogos
    const catalogLists = [
      {
        column: 1,
        name: 'ListaGenero',
        values: generos.map(g => g.Descripcion),
      },
      {
        column: 2,
        name: 'ListaEstadoCivil',
        values: estadosCiviles.map(e => e.Descripcion),
      },
      {
        column: 3,
        name: 'ListaEscolaridad',
        values: escolaridades.map(e => e.Descripcion),
      },
      {
        column: 4,
        name: 'ListaPuestos',
        values: puestos.map(p => p.NombrePuesto),
      },
      {
        column: 5,
        name: 'ListaSites',
        values: sites.map(s => s.Descripcion),
      },
    ];

    catalogLists.forEach(catalog => {
      catalog.values.forEach((value, index) => {
        catalogsSheet.getCell(index + 2, catalog.column).value = value;
      });

      if (catalog.values.length > 0) {
        const lastRow = catalog.values.length + 1;
        const columnLetter = String.fromCharCode(64 + catalog.column);

        workbook.definedNames.add(
          `'Catalogos'!$${columnLetter}$2:$${columnLetter}$${lastRow}`,
          catalog.name
        );
      }
    });

    catalogsSheet.views = [
      {
        state: 'frozen',
        ySplit: 1,
      },
    ];

    catalogsSheet.autoFilter = {
      from: 'A1',
      to: {
        row: Math.max(
          1,
          ...catalogLists.map(c => c.values.length + 1)
        ),
        column: 5,
      },
    };

    // ── 7. Hoja principal de expedientes ──

    const mainSheet = workbook.addWorksheet('Expedientes');

    mainSheet.views = [
      {
        state: 'frozen',
        ySplit: 1,
        xSplit: 1,
      },
    ];

    mainSheet.columns = [
      // Identificador interno oculto
      { header: 'ID Empleado', key: 'idEmpleado', width: 15, hidden: true },

      // Identificación del empleado
      { header: 'Número de Empleado (Solo lectura)', key: 'numeroEmpleado', width: 30 },
      { header: 'Nombre', key: 'nombre', width: 22 },
      { header: 'Primer Apellido', key: 'primerApellido', width: 22 },
      { header: 'Segundo Apellido', key: 'segundoApellido', width: 22 },
      { header: 'CURP', key: 'curp', width: 24 },
      { header: 'RFC', key: 'rfc', width: 20 },
      { header: 'NSS', key: 'numeroSeguroSocial', width: 20 },

      // Información personal
      { header: 'Fecha de Nacimiento', key: 'fechaNacimiento', width: 22 },
      { header: 'Género', key: 'genero', width: 20 },
      { header: 'Estado Civil', key: 'estadoCivil', width: 22 },
      { header: 'Escolaridad', key: 'escolaridad', width: 25 },
      { header: 'Fecha de Ingreso', key: 'fechaIngreso', width: 22 },

      // Información laboral
      { header: 'Correo Electrónico', key: 'correo', width: 32 },
      { header: 'Teléfono Móvil', key: 'telefonoMovil', width: 22 },
      { header: 'Teléfono Local', key: 'telefonoLocal', width: 22 },
      { header: 'Puesto', key: 'puesto', width: 30 },
      { header: 'Ubicación / Site', key: 'site', width: 25 },

      // Domicilio
      { header: 'Código Postal', key: 'codigoPostal', width: 18 },
      { header: 'Calle', key: 'calle', width: 30 },
      { header: 'Número Exterior', key: 'numeroExterior', width: 20 },
      { header: 'Número Interior', key: 'numeroInterior', width: 20 },
      { header: 'Colonia', key: 'colonia', width: 30 },
      { header: 'Municipio', key: 'municipio', width: 25 },
      { header: 'Estado', key: 'estadoDomicilio', width: 25 },

      // Datos bancarios
      { header: 'Banco', key: 'banco', width: 25 },
      { header: 'Cuenta Bancaria', key: 'cuentaBancaria', width: 28 },

      // Lugar de nacimiento
      { header: 'Lugar de Nacimiento', key: 'lugarNacimiento', width: 28 },
      { header: 'País de Nacimiento', key: 'pais', width: 25 },
      { header: 'Nacionalidad', key: 'nacionalidad', width: 25 },
      { header: 'Estado de Nacimiento', key: 'estadoNacimiento', width: 25 },

      // Identificadores externos de nómina (al final)
      { header: 'Sistema de Origen', key: 'sistemaOrigen', width: 25 },
      { header: 'Empresa de Origen', key: 'empresaOrigen', width: 30 },
      { header: 'Identificador Externo', key: 'identificadorExterno', width: 25 },
    ];

    // ── 8. Estilizar encabezados ──

    const headerRow = mainSheet.getRow(1);

    headerRow.height = 35;

    headerRow.eachCell((cell, colNumber) => {
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: {
          argb: colNumber === 1 ? 'FF475569' : 'FF1E293B',
        },
      };

      cell.font = {
        name: 'Calibri',
        size: 10,
        bold: true,
        color: { argb: 'FFFFFFFF' },
      };

      cell.alignment = {
        vertical: 'middle',
        horizontal: 'center',
        wrapText: true,
      };
    });

    // ── 9. Agregar empleados existentes ──

    empleados.forEach(empleado => {

      const domicilio = domicilioMap.get(empleado.idEmpleado);
      const bancario = bancarioMap.get(empleado.idEmpleado);
      const nacimiento = nacimientoMap.get(empleado.idEmpleado);
      const identificadorExterno = identificadorExternoMap.get(
        empleado.idEmpleado
      );

      const row = mainSheet.addRow({
        idEmpleado: empleado.idEmpleado,
        numeroEmpleado: empleado.numeroEmpleado ?? '',
        nombre: empleado.nombre ?? '',
        primerApellido: empleado.primerApellido ?? '',
        segundoApellido: empleado.segundoApellido ?? '',
        curp: empleado.curp ?? '',
        rfc: empleado.rfc ?? '',
        numeroSeguroSocial: empleado.numeroSeguroSocial ?? '',
        fechaNacimiento: empleado.fechaNacimiento ?? null,
        genero: empleado.idGenero ? generoMap.get(empleado.idGenero) ?? '' : '',
        estadoCivil: empleado.idEstadoCivil
          ? estadoCivilMap.get(empleado.idEstadoCivil) ?? ''
          : '',
        escolaridad: empleado.idNivelEstudios
          ? escolaridadMap.get(empleado.idNivelEstudios) ?? ''
          : '',
        fechaIngreso: empleado.fechaIngreso ?? null,
        correo: empleado.correo ?? '',
        telefonoMovil: empleado.telefonoMovil ?? '',
        telefonoLocal: empleado.telefonoLocal ?? '',
        puesto: empleado.idPuesto
          ? puestoMap.get(empleado.idPuesto) ?? ''
          : '',
        site: empleado.idSite
          ? siteMap.get(empleado.idSite) ?? ''
          : '',
        codigoPostal: domicilio?.codigoPostal ?? '',
        calle: domicilio?.calle ?? '',
        numeroExterior: domicilio?.numeroExterior ?? '',
        numeroInterior: domicilio?.numeroInterior ?? '',
        colonia: domicilio?.colonia ?? '',
        municipio: domicilio?.municipio ?? '',
        estadoDomicilio: domicilio?.estado ?? '',
        banco: bancario?.banco ?? '',
        cuentaBancaria: bancario?.cuentaBancaria ?? '',
        lugarNacimiento: nacimiento?.lugar ?? '',
        pais: nacimiento?.pais ?? '',
        nacionalidad: nacimiento?.nacionalidad ?? '',
        estadoNacimiento: nacimiento?.estado ?? '',
        // Identificadores externos
        sistemaOrigen: identificadorExterno?.sistemaOrigen ?? '',
        empresaOrigen: identificadorExterno?.empresaOrigen ?? '',
        identificadorExterno: identificadorExterno?.identificador ?? '',
      });

      // Formato de fechas
      row.getCell(9).numFmt = 'yyyy-mm-dd';
      row.getCell(13).numFmt = 'yyyy-mm-dd';

      // Diferenciar visualmente el número de empleado
      row.getCell(2).font = {
        color: { argb: 'FF64748B' },
        italic: true,
      };
    });

    // ── 10. Configurar listas desplegables ──
    const dropdownColumns = [
      {
        column: 10,
        catalogName: 'ListaGenero',
        error: 'Selecciona un género disponible en el catálogo.',
      },
      {
        column: 11,
        catalogName: 'ListaEstadoCivil',
        error: 'Selecciona un estado civil disponible en el catálogo.',
      },
      {
        column: 12,
        catalogName: 'ListaEscolaridad',
        error: 'Selecciona una escolaridad disponible en el catálogo.',
      },
      {
        column: 17,
        catalogName: 'ListaPuestos',
        error: 'Selecciona un puesto disponible en el catálogo.',
      },
      {
        column: 18,
        catalogName: 'ListaSites',
        error: 'Selecciona una ubicación disponible en el catálogo.',
      },
    ];

    dropdownColumns.forEach(dropdown => {
      const catalog = catalogLists.find(
        c => c.name === dropdown.catalogName
      );
      if (!catalog || catalog.values.length === 0) {
        return;
      }

      for (let rowNumber = 2; rowNumber <= mainSheet.rowCount; rowNumber++) {

        mainSheet.getCell(rowNumber, dropdown.column).dataValidation = {
          type: 'list',
          allowBlank: true,
          formulae: [`=${dropdown.catalogName}`],
          showInputMessage: true,
          promptTitle: 'Selecciona una opción',
          prompt: 'Utiliza la lista desplegable para seleccionar un valor.',
          showErrorMessage: true,
          errorStyle: 'stop',
          errorTitle: 'Valor no permitido',
          error: dropdown.error,
        };
      }
    });

    // ── 11. Filtros y formato de la hoja ──
    mainSheet.autoFilter = {
      from: 'B1',
      to: {
        row: 1,
        column: mainSheet.columnCount,
      },
    };

    mainSheet.eachRow((row, rowNumber) => {

      if (rowNumber > 1) {

        row.alignment = {
          vertical: 'middle',
        };

        if (rowNumber % 2 === 0) {

          row.eachCell(cell => {
            cell.fill = {
              type: 'pattern',
              pattern: 'solid',
              fgColor: { argb: 'FFF1F5F9' },
            };
          });
        }
      }
    });

    // ── 12. Generar archivo ──
    const buffer = await workbook.xlsx.writeBuffer();

    return Buffer.from(buffer);
  }

  // ─────────────────────────────────────────────────────────────
  // ACTUALIZACIÓN MASIVA DE EXPEDIENTES
  // ─────────────────────────────────────────────────────────────
  async updateBulkExpedientes(
    companyId: number,
    user: ActiveUserDto,
    file: Express.Multer.File
  ) {
    if (!user.idTenant) {
      throw new InternalServerErrorException(
        'El usuario no tiene un tenant asignado.'
      );
    }

    if (!file?.buffer?.length) {
      throw new BadRequestException('Debes proporcionar un archivo Excel.');
    }

    const workbook = new ExcelJS.Workbook();

    try {
      await workbook.xlsx.load(file.buffer as any);
    } catch {
      throw new BadRequestException(
        'No fue posible leer el archivo. Verifica que sea un Excel .xlsx válido.'
      );
    }

    const sheet = workbook.getWorksheet('Expedientes');

    if (!sheet || sheet.rowCount < 2) {
      throw new BadRequestException(
        'El archivo no contiene la hoja Expedientes o no tiene registros.'
      );
    }

    // ── 1. Leer filas del Excel ──
    const filas: Array<{
      numeroFila: number;
      idEmpleado: number;
      valores: Record<string, any>;
    }> = [];

    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
      const row = sheet.getRow(rowNumber);

      const idEmpleado = Number(row.getCell(1).value);

      // Ignorar filas completamente vacías
      if (!row.getCell(1).value) {
        continue;
      }

      if (!Number.isInteger(idEmpleado) || idEmpleado <= 0) {
        filas.push({
          numeroFila: rowNumber,
          idEmpleado: 0,
          valores: {},
        });
        continue;
      }

      filas.push({
        numeroFila: rowNumber,
        idEmpleado,
        valores: {
          nombre: this.getExcelString(row.getCell(3).value),
          primerApellido: this.getExcelString(row.getCell(4).value),
          segundoApellido: this.getExcelString(row.getCell(5).value),
          curp: this.getExcelString(row.getCell(6).value)?.toUpperCase(),
          rfc: this.getExcelString(row.getCell(7).value),
          numeroSeguroSocial: this.getExcelString(row.getCell(8).value),
          fechaNacimiento: row.getCell(9).value,
          genero: this.getExcelString(row.getCell(10).value),
          estadoCivil: this.getExcelString(row.getCell(11).value),
          escolaridad: this.getExcelString(row.getCell(12).value),
          fechaIngreso: row.getCell(13).value,
          correo: this.getExcelString(row.getCell(14).value),
          telefonoMovil: this.getExcelString(row.getCell(15).value),
          telefonoLocal: this.getExcelString(row.getCell(16).value),
          puesto: this.getExcelString(row.getCell(17).value),
          site: this.getExcelString(row.getCell(18).value),

          codigoPostal: this.getExcelString(row.getCell(19).value),
          calle: this.getExcelString(row.getCell(20).value),
          numeroExterior: this.getExcelString(row.getCell(21).value),
          numeroInterior: this.getExcelString(row.getCell(22).value),
          colonia: this.getExcelString(row.getCell(23).value),
          municipio: this.getExcelString(row.getCell(24).value),
          estadoDomicilio: this.getExcelString(row.getCell(25).value),

          banco: this.getExcelString(row.getCell(26).value),
          cuentaBancaria: this.getExcelString(row.getCell(27).value),

          lugarNacimiento: this.getExcelString(row.getCell(28).value),
          pais: this.getExcelString(row.getCell(29).value),
          nacionalidad: this.getExcelString(row.getCell(30).value),
          estadoNacimiento: this.getExcelString(row.getCell(31).value),

          sistemaOrigen: this.getExcelString(row.getCell(32).value),
          empresaOrigen: this.getExcelString(row.getCell(33).value),
          identificadorExterno: this.getExcelString(row.getCell(34).value),
        },
      });
    }

    if (!filas.length) {
      throw new BadRequestException(
        'El archivo no contiene empleados para actualizar.'
      );
    }

    // ── 2. Obtener empleados pertenecientes a la empresa ──

    const idsEmpleados = filas
      .filter(f => f.idEmpleado > 0)
      .map(f => f.idEmpleado);

    const empleados = await this.prisma.empleados.findMany({
      where: {
        idEmpleado: { in: idsEmpleados },
        idTenant: user.idTenant,
        idEmpresa: companyId,
        activo: true,
      },
      select: {
        idEmpleado: true,
        curp: true,
        activo: true,
      },
    });

    const empleadosMap = new Map(
      empleados.map(e => [e.idEmpleado, e])
    );

    // ── 3. Obtener empleados activos para validar CURP ──

    const empleadosActivos = await this.prisma.empleados.findMany({
      where: {
        idTenant: user.idTenant,
        idEmpresa: companyId,
        activo: true,
        curp: {
          not: null,
        },
      },
      select: {
        idEmpleado: true,
        curp: true,
      },
    });

    // CURP -> IDs de empleados que la utilizan actualmente
    const curpMap = new Map<string, Set<number>>();

    empleadosActivos.forEach(empleado => {
      const curp = this.normalizeCurp(empleado.curp);

      if (!curp) return;

      if (!curpMap.has(curp)) {
        curpMap.set(curp, new Set<number>());
      }

      curpMap.get(curp)!.add(empleado.idEmpleado);
    });

    // ── 4. Obtener catálogos ──

    const [
      generos,
      estadosCiviles,
      escolaridades,
      puestos,
      sites,
    ] = await Promise.all([

      this.prisma.catGenero.findMany({
        where: { Activo: true },
      }),

      this.prisma.catEstadoCivil.findMany({
        where: { Activo: true },
      }),

      this.prisma.catEscolaridad.findMany({
        where: { Activo: true },
      }),

      this.prisma.catPuestos.findMany({
        where: {
          idEmpresa: companyId,
          idTenant: user.idTenant,
          Activo: true,
          aprobada: true,
          pendiente: false,
        },
        select: {
          idPuesto: true,
          NombrePuesto: true,
        },
      }),

      this.prisma.catSites.findMany({
        where: {
          idEmpresa: companyId,
          idTenant: user.idTenant,
          Activo: true,
        },
        select: {
          idSite: true,
          Descripcion: true,
        },
      }),
    ]);

    const generoMap = new Map(
      generos.map(g => [
        this.normalizeCatalogValue(g.Descripcion),
        g.idGenero,
      ])
    );

    const estadoCivilMap = new Map(
      estadosCiviles.map(e => [
        this.normalizeCatalogValue(e.Descripcion),
        e.idEstadoCivil,
      ])
    );

    const escolaridadMap = new Map(
      escolaridades.map(e => [
        this.normalizeCatalogValue(e.Descripcion),
        e.idNivelEstudios,
      ])
    );

    const puestoMap = new Map(
      puestos.map(p => [
        this.normalizeCatalogValue(p.NombrePuesto),
        p.idPuesto,
      ])
    );

    const siteMap = new Map(
      sites.map(s => [
        this.normalizeCatalogValue(s.Descripcion),
        s.idSite,
      ])
    );

    // ── 5. Procesar empleados individualmente ──

    const errores: Array<{
      fila: number;
      idEmpleado: number | null;
      mensaje: string;
    }> = [];

    let actualizados = 0;
    let omitidos = 0;

    for (const fila of filas) {
      const { numeroFila, idEmpleado, valores } = fila;

      try {
        if (!idEmpleado) {
          throw new Error('El ID interno del empleado no es válido.');
        }

        const empleadoActual = empleadosMap.get(idEmpleado);

        if (!empleadoActual) {
          throw new Error(
            'El empleado no existe, no pertenece a esta empresa o está inactivo.'
          );
        }

        // ── 5.1 Validar CURP duplicada ──

        const nuevaCurp = this.normalizeCurp(valores.curp);
        const curpActual = this.normalizeCurp(empleadoActual.curp);

        if (nuevaCurp && nuevaCurp !== curpActual) {
          const propietarios = curpMap.get(nuevaCurp);

          const duplicado = propietarios
            ? [...propietarios].some(id => id !== idEmpleado)
            : false;

          if (duplicado) {
            throw new Error(
              `La CURP ${nuevaCurp} ya pertenece a otro empleado activo de esta empresa.`
            );
          }
        }

        // ── 5.2 Preparar actualización del empleado ──

        const empleadoData: Record<string, any> = {};

        const camposEmpleado = [
          'nombre',
          'primerApellido',
          'segundoApellido',
          'curp',
          'rfc',
          'numeroSeguroSocial',
          'correo',
          'telefonoMovil',
          'telefonoLocal',
        ];

        camposEmpleado.forEach(campo => {
          const valor = valores[campo];

          if (valor !== undefined && valor !== null && valor !== '') {
            empleadoData[campo] = valor;
          }
        });

        // Fechas
        if (valores.fechaNacimiento !== null &&
          valores.fechaNacimiento !== undefined &&
          valores.fechaNacimiento !== '') {
          empleadoData.fechaNacimiento =
            this.parseExcelDate(valores.fechaNacimiento);
        }

        if (valores.fechaIngreso !== null &&
          valores.fechaIngreso !== undefined &&
          valores.fechaIngreso !== '') {
          empleadoData.fechaIngreso =
            this.parseExcelDate(valores.fechaIngreso);
        }

        // Catálogos
        const catalogFields = [
          {
            excelField: 'genero',
            dbField: 'idGenero',
            catalog: generoMap,
            label: 'Género',
          },
          {
            excelField: 'estadoCivil',
            dbField: 'idEstadoCivil',
            catalog: estadoCivilMap,
            label: 'Estado civil',
          },
          {
            excelField: 'escolaridad',
            dbField: 'idNivelEstudios',
            catalog: escolaridadMap,
            label: 'Escolaridad',
          },
          {
            excelField: 'puesto',
            dbField: 'idPuesto',
            catalog: puestoMap,
            label: 'Puesto',
          },
          {
            excelField: 'site',
            dbField: 'idSite',
            catalog: siteMap,
            label: 'Ubicación',
          },
        ];

        for (const field of catalogFields) {
          const value = valores[field.excelField];

          if (!value) continue;

          const id = field.catalog.get(
            this.normalizeCatalogValue(value)
          );

          if (!id) {
            throw new Error(
              `${field.label}: "${value}" no existe en el catálogo activo de esta empresa.`
            );
          }

          empleadoData[field.dbField] = id;
        }

        // ── 5.3 Preparar domicilio ──

        const domicilioData: Record<string, any> = {};

        const domicilioFields = {
          codigoPostal: 'codigoPostal',
          calle: 'calle',
          numeroExterior: 'numeroExterior',
          numeroInterior: 'numeroInterior',
          colonia: 'colonia',
          municipio: 'municipio',
          estadoDomicilio: 'estado',
        };

        Object.entries(domicilioFields).forEach(([excelField, dbField]) => {
          const value = valores[excelField];

          if (value !== undefined && value !== null && value !== '') {
            domicilioData[dbField] = value;
          }
        });

        // ── 5.4 Preparar datos bancarios ──

        const bancarioData: Record<string, any> = {};

        if (valores.banco) {
          bancarioData.banco = valores.banco;
        }

        if (valores.cuentaBancaria) {
          bancarioData.cuentaBancaria = valores.cuentaBancaria;
        }

        // ── 5.5 Preparar lugar de nacimiento ──

        const nacimientoData: Record<string, any> = {};

        const nacimientoFields = {
          lugarNacimiento: 'lugar',
          pais: 'pais',
          nacionalidad: 'nacionalidad',
          estadoNacimiento: 'estado',
        };

        Object.entries(nacimientoFields).forEach(([excelField, dbField]) => {
          const value = valores[excelField];

          if (value !== undefined && value !== null && value !== '') {
            nacimientoData[dbField] = value;
          }
        });

        // ── 5.6 Validar identificador externo ──

        const sistemaOrigen = valores.sistemaOrigen;
        const empresaOrigen = valores.empresaOrigen;
        const identificadorExterno = valores.identificadorExterno;

        const tieneDatosExternos = Boolean(
          sistemaOrigen || empresaOrigen || identificadorExterno
        );

        if (
          tieneDatosExternos &&
          (!sistemaOrigen || !empresaOrigen || !identificadorExterno)
        ) {
          throw new Error(
            'Para guardar el identificador externo debes completar Sistema de Origen, Empresa de Origen e Identificador Externo.'
          );
        }

        // Si no hay ningún dato para actualizar, no se genera una escritura.
        const tieneActualizacion =
          Object.keys(empleadoData).length > 0 ||
          Object.keys(domicilioData).length > 0 ||
          Object.keys(bancarioData).length > 0 ||
          Object.keys(nacimientoData).length > 0 ||
          tieneDatosExternos;

        if (!tieneActualizacion) {
          omitidos++;
          continue;
        }

        // ── 5.7 Guardar todo en una transacción por empleado ──

        await this.prisma.$transaction(async tx => {

          // Empleados
          if (Object.keys(empleadoData).length > 0) {
            await tx.empleados.update({
              where: {
                idEmpleado,
              },
              data: empleadoData,
            });
          }

          // DomicilioEmpleado
          if (Object.keys(domicilioData).length > 0) {
            await tx.domicilioEmpleado.upsert({
              where: {
                idEmpleado,
              },
              create: {
                idEmpleado,
                ...domicilioData,
              },
              update: domicilioData,
            });
          }

          // DatosBancarios
          if (Object.keys(bancarioData).length > 0) {
            await tx.datosBancarios.upsert({
              where: {
                idEmpleado,
              },
              create: {
                idEmpleado,
                ...bancarioData,
              },
              update: bancarioData,
            });
          }

          // LugarNacimiento
          if (Object.keys(nacimientoData).length > 0) {
            await tx.lugarNacimiento.upsert({
              where: {
                idEmpleado,
              },
              create: {
                idEmpleado,
                ...nacimientoData,
              },
              update: nacimientoData,
            });
          }

          // EmpleadoIdentificadoresExternos
          if (tieneDatosExternos) {
            const identificadorExistente =
              await tx.empleadoIdentificadoresExternos.findFirst({
                where: {
                  idTenant: user.idTenant,
                  idEmpleado,
                  sistemaOrigen,
                  empresaOrigen,
                  tipoIdentificador: 'NUMERO_EMPLEADO',
                },
                select: {
                  idIdentificadorExterno: true,
                },
              });

            if (identificadorExistente) {
              await tx.empleadoIdentificadoresExternos.update({
                where: {
                  idIdentificadorExterno:
                    identificadorExistente.idIdentificadorExterno,
                },
                data: {
                  identificador: identificadorExterno,
                  activo: true,
                },
              });
            } else {
              await tx.empleadoIdentificadoresExternos.create({
                data: {
                  idTenant: user.idTenant,
                  idEmpleado,
                  sistemaOrigen,
                  empresaOrigen,
                  identificador: identificadorExterno,
                  activo: true,
                  // tipoIdentificador usa el default de la BD/Prisma
                },
              });
            }
          }
        });

        // ── 5.8 Actualizar mapa de CURP después de guardar ──

        if (nuevaCurp && nuevaCurp !== curpActual) {

          if (curpActual) {
            const anteriores = curpMap.get(curpActual);

            anteriores?.delete(idEmpleado);

            if (anteriores?.size === 0) {
              curpMap.delete(curpActual);
            }
          }

          if (!curpMap.has(nuevaCurp)) {
            curpMap.set(nuevaCurp, new Set<number>());
          }

          curpMap.get(nuevaCurp)!.add(idEmpleado);
        }

        actualizados++;

      } catch (error: any) {
        errores.push({
          fila: numeroFila,
          idEmpleado: idEmpleado || null,
          mensaje: error?.message || 'Error desconocido al actualizar el empleado.',
        });
      }
    }

    // ── 6. Respuesta final ──

    return {
      mensaje: 'Proceso de actualización masiva finalizado.',
      totalFilas: filas.length,
      actualizados,
      omitidos,
      rechazados: errores.length,
      errores,
    };
  }

  // ─────────────────────────────────────────────────────────────
  // HELPERS
  // ─────────────────────────────────────────────────────────────

  private calcularMesesTranscurridos(fechaReferencia: Date | string | null | undefined, ahora: Date = new Date()): number {
    if (!fechaReferencia) return 0;
    const fecha = new Date(fechaReferencia);
    if (Number.isNaN(fecha.getTime())) return 0;

    let meses =
      (ahora.getFullYear() - fecha.getFullYear()) * 12 +
      (ahora.getMonth() - fecha.getMonth());

    if (ahora.getDate() < fecha.getDate()) {
      meses -= 1;
    }

    return Math.max(0, meses);
  }

  private parseDateOnlyUtc(dateInput: string): Date {
    const raw = String(dateInput ?? '').trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);

    if (match) {
      const year = Number(match[1]);
      const month = Number(match[2]) - 1;
      const day = Number(match[3]);
      const parsed = new Date(Date.UTC(year, month, day));

      if (
        !Number.isNaN(parsed.getTime()) &&
        parsed.getUTCFullYear() === year &&
        parsed.getUTCMonth() === month &&
        parsed.getUTCDate() === day
      ) {
        return parsed;
      }
    }

    const fallback = new Date(raw);
    if (Number.isNaN(fallback.getTime())) {
      throw new BadRequestException('La fecha de reingreso proporcionada no es válida.');
    }

    return new Date(
      Date.UTC(
        fallback.getUTCFullYear(),
        fallback.getUTCMonth(),
        fallback.getUTCDate(),
      ),
    );
  }

  private getExcelString(value: any): string | undefined {
    if (value === null || value === undefined) {
      return undefined;
    }

    if (typeof value === 'object') {
      if (value.text !== undefined) {
        return String(value.text).trim() || undefined;
      }

      if (Array.isArray(value.richText)) {
        return value.richText
          .map((item: any) => item.text)
          .join('')
          .trim() || undefined;
      }

      return undefined;
    }

    const result = String(value).trim();

    return result || undefined;
  }

  private normalizeCatalogValue(value: string | null | undefined): string {
    return (value ?? '').trim().toLocaleUpperCase('es-MX');
  }

  private normalizeCurp(value: string | null | undefined): string {
    return (value ?? '').trim().toUpperCase();
  }

  private parseExcelDate(value: any): Date {
    if (value instanceof Date && !isNaN(value.getTime())) {
      return value;
    }

    // Excel almacena fechas como números seriales.
    if (typeof value === 'number') {
      const date = new Date(
        Date.UTC(1899, 11, 30) + value * 86400000
      );

      if (!isNaN(date.getTime())) {
        return date;
      }
    }

    if (typeof value === 'string') {
      const normalized = value.trim();

      // Evitar diferencias de zona horaria para YYYY-MM-DD.
      const isoMatch = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);

      if (isoMatch) {
        const year = Number(isoMatch[1]);
        const month = Number(isoMatch[2]);
        const day = Number(isoMatch[3]);

        const date = new Date(Date.UTC(year, month - 1, day));

        if (
          date.getUTCFullYear() === year &&
          date.getUTCMonth() === month - 1 &&
          date.getUTCDate() === day
        ) {
          return date;
        }
      }

      const parsed = new Date(normalized);

      if (!isNaN(parsed.getTime())) {
        return parsed;
      }
    }

    throw new Error(`La fecha "${value}" no tiene un formato válido. Utiliza YYYY-MM-DD.`);
  }

}

/**
 * Parsea cadenas de texto de horario como:
 * "09:00 - 18:00", "9:00-18:00", "09:00 a 18:00", "9-18", etc.
 * Retorna { horaEntrada: '09:00', horaSalida: '18:00' } o null si no es horario válido.
 */
function parseTimeRange(timeStr: string): { horaEntrada: string; horaSalida: string } | null {
  if (!timeStr) return null;
  const clean = timeStr.trim().toLowerCase();
  if (['descanso', 'n/a', 'na', 'off', 'libre', '-'].includes(clean)) return null;

  // Busca dos grupos de horas separados por guion, 'a' o 'to'
  // Ejemplos: "09:00 - 18:00", "9:30 a 18:30", "9 - 6" (asumiendo 24h o formato explícito)
  const regex = /(\d{1,2})(?::(\d{2}))?\s*(?:-|a|to)\s*(\d{1,2})(?::(\d{2}))?/i;
  const match = clean.match(regex);

  if (!match) return null;

  let [, h1, m1, h2, m2] = match;
  let hour1 = parseInt(h1, 10);
  let min1 = m1 ? parseInt(m1, 10) : 0;
  let hour2 = parseInt(h2, 10);
  let min2 = m2 ? parseInt(m2, 10) : 0;

  // Si ponen horas en formato 1-12 por error común (ej. 9 a 6 de la tarde)
  if (hour2 < hour1 && hour2 <= 11) {
    hour2 += 12;
  }

  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    horaEntrada: `${pad(hour1)}:${pad(min1)}`,
    horaSalida: `${pad(hour2)}:${pad(min2)}`,
  };
}

