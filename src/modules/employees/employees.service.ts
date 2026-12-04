import { BadRequestException, ConflictException, Inject, Injectable, InternalServerErrorException, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { COMMS_EVENTO_EMPLEADO, emitirHecho } from 'src/common/events/comms-hechos';
import { PrismaService } from 'src/prisma/prisma.service';
import { EmployeeQueryResult, EmployeeSchedule, ExportEmployeesFilters, SubordinateResponse } from './interfaces/employee.interface';
import { SaveSalaryDto } from './dto/save-salary.dto';
import { ActiveUserDto } from '../auth/dto/active-user.dto';
import { Prisma } from 'generated/prisma/client';
import { IntegrationsFactory } from '../integrations/providers/factory.service';
import { UpdateEmployeeScheduleDto } from './dto/update-employee-schedule.dto';
import { UpdateAttendanceConfigDto } from './dto/update-attendance-config.dto';
import { UpdateEmployeeGeneralDataDto } from './dto/update-employee-general-data.dto';
import { buildEmployeeStatusCondition, condicionBusquedaColaborador } from './busqueda-colaborador';
import { UpdateEmployeeExternalIdentifiersDto } from './dto/update-employee-external-identifiers.dto';
import * as ExcelJS from 'exceljs';
import { ExcelColumn, ExcelExportService } from 'src/common/services/excel-export.service';

@Injectable()
export class EmployeesService {
  private readonly logger = new Logger(EmployeesService.name);

  constructor(
    private prisma: PrismaService,
    private integrationFactory: IntegrationsFactory,
    private readonly excelExportService: ExcelExportService,
    @Optional() @Inject(EventEmitter2) private readonly eventos?: EventEmitter2,
  ) { }

  // OBTENER EMPLEADO POR ID CON HORARIOS, SEDES, DIDS E IDENTIFICADORES EXTERNOS
  async findOne(
    companyId: number,
    employeeId: number
  ): Promise<EmployeeQueryResult> {

    const employeePromise = this.prisma.$queryRaw<EmployeeQueryResult[]>`
    SELECT 
      ep.idEmpleado,
      ep.numeroEmpleado,
      ep.nombre,
      ep.primerApellido,
      ep.segundoApellido,
      ep.curp,
      ep.rfc,
      ep.numeroSeguroSocial,
      ep.correo,
      ep.telefonoMovil,
      ep.fechaNacimiento,
      ep.fechaIngreso,
      p.idPuesto,
      p.nombrePuesto,
      tp.idTipoPuesto,
      tp.Descripcion as TipoPuesto,
      ns.IdNivelSalario,
      ns.NombreNivel as NivelSalarioNombre,
      ns.Descripcion as NivelSalarioDescripcion, 
      ns.SalarioMinimo as NivelSalarioSalarioMinimo,
      ns.SalarioMaximo as NivelSalarioSalarioMaximo,
      emp.idEmpresa,
      emp.nombre_comercial as Empresa,
      s.idSite,
      s.Descripcion as Ubicacion,
      s.TipoAsistencia as tipoAsistenciaUbicacionPrincipal,
      a.idArea,
      a.Descripcion as Area,
      hs.idHistorialSalario as idSalario,
      hs.salarioBruto,
      hs.salarioNeto,
      hs.bono,
      hs.fechaInicio as fechaInicioSalario,
      tm.idTipoMoneda,
      tm.codigo as TipoMoneda,
      cpp.idPeriodicidadPago,
      cpp.descripcion as PeriodicidadPago,
      jefe.idEmpleado as idJefeDirecto,
      jefe.nombre as nombreJefeDirecto,
      jefe.primerApellido as primerApellidoJefeDirecto,
      jefe.segundoApellido as segundoApellidoJefeDirecto, 
      ep.idModalidad as idModalidadHorario, 
      cm.Descripcion as ModalidadHorario,
      CAST(
        EXISTS(
          SELECT 1 FROM auth_user u 
          WHERE u.uuid = ep.idUsuario 
            AND u.is_active = 1
        ) AS UNSIGNED
      ) AS tieneUsuarioActivo
    FROM Empleados ep
    JOIN CatPuestos p ON ep.idPuesto = p.idPuesto
    JOIN CatTipoPuesto tp ON tp.idTipoPuesto = p.idTipoPuesto
    JOIN CatNivelesSalario ns ON ns.IdNivelSalario = p.IdNivelSalario
    JOIN CatAreas a ON a.idArea = p.idArea
    JOIN CatEmpresas emp ON emp.idEmpresa = ep.idEmpresa
    JOIN CatSites s ON s.idSite = ep.idSite
    LEFT JOIN Empleados jefe ON ep.idJefeInmediato = jefe.idEmpleado
    LEFT JOIN HistorialSalarios hs ON hs.idEmpleado = ep.idEmpleado AND hs.actual = true
    LEFT JOIN CatTiposMoneda tm ON tm.idTipoMoneda = hs.idTipoMoneda
    LEFT JOIN CatPeriodicidadesPago cpp ON cpp.idPeriodicidadPago = hs.idPeriodicidadPago
    LEFT JOIN CatModalidad cm ON cm.idModalidad = ep.idModalidad
    WHERE ep.idEmpleado = ${employeeId}
      AND ep.idEmpresa = ${companyId}
      AND ep.activo = true;
  `;

    // HORARIOS DEL EMPLEADO
    const schedulesPromise = this.prisma.$queryRaw<EmployeeSchedule[]>`
    SELECT 
      idHorario,
      DiaSemana,
      HoraEntrada,
      HoraSalida, 
      Modalidad
    FROM HorariosEmpleado
    WHERE idEmpleado = ${employeeId}
    ORDER BY 
      FIELD(
        DiaSemana,
        'Lunes',
        'Martes',
        'Miércoles',
        'Miercoles',
        'Jueves',
        'Viernes',
        'Sábado',
        'Sabado',
        'Domingo'
      ),
      HoraEntrada ASC;
  `;

    // SEDES AUTORIZADAS (RelEmpleadosSites)
    const allowedSitesPromise = this.prisma.$queryRaw<any[]>`
    SELECT 
      res.idEmpleadoSite,
      s.idSite,
      s.Descripcion as nombreUbicacion,
      s.TipoAsistencia as tipoAsistenciaSede,
      COALESCE(res.MetodoAsistencia, s.TipoAsistencia) as metodoAsistenciaAsignado,
      res.EsPrincipal,
      res.Activo
    FROM RelEmpleadosSites res
    JOIN CatSites s ON s.idSite = res.idSite
    WHERE res.idEmpleado = ${employeeId}
      AND res.idEmpresa = ${companyId}
      AND res.Activo = 1;
  `;

    // DIDS AUTORIZADOS
    const didsPromise = this.prisma.$queryRaw<any[]>`
    SELECT 
      d.Did,
      d.idSite,
      d.nombreUbicacion,
      d.origen,
      d.motivo,
      CAST(
        CASE 
          WHEN d.origen = 'EXTRA' THEN 1
          WHEN exc.idExcepcion IS NOT NULL THEN 0 
          ELSE 1 
        END AS UNSIGNED
      ) as habilitado
    FROM (
      -- 1. DIDs de las sedes con IVR asignadas al colaborador
      SELECT 
        sd.Did,
        s.idSite,
        s.Descripcion as nombreUbicacion,
        'UBICACION' as origen,
        NULL as motivo
      FROM RelEmpleadosSites res
      JOIN CatSites s ON s.idSite = res.idSite
      JOIN CatSitesDids sd
        ON sd.idSite = s.idSite
        AND sd.Activo = 1
      WHERE res.idEmpleado = ${employeeId} 
        AND res.idEmpresa = ${companyId}
        AND res.Activo = 1
        AND (
          res.MetodoAsistencia = 'IVR'
          OR (
            res.MetodoAsistencia IS NULL
            AND s.TipoAsistencia = 'IVR'
          )
        )

      UNION ALL

      -- 2. DIDs personalizados EXTRA asignados al colaborador
      SELECT 
        e_extra.Did,
        NULL as idSite,
        'Número Personalizado' as nombreUbicacion,
        'EXTRA' as origen,
        e_extra.Motivo as motivo
      FROM RelEmpleadosDidsExcepciones e_extra
      WHERE e_extra.idEmpleado = ${employeeId}
        AND e_extra.idEmpresa = ${companyId}
        AND e_extra.TipoExcepcion = 'EXTRA'
        AND e_extra.Activo = 1
    ) d
    LEFT JOIN RelEmpleadosDidsExcepciones exc 
      ON exc.idEmpleado = ${employeeId} 
      AND exc.idEmpresa = ${companyId}
      AND exc.Did = d.Did 
      AND exc.TipoExcepcion = 'BLOQUEADO'
      AND exc.Activo = 1
    ORDER BY d.nombreUbicacion ASC, d.Did ASC;
  `;

    // IDENTIFICADORES EXTERNOS DEL EMPLEADO
    const externalIdentifiersPromise = this.prisma.$queryRaw<any[]>`
    SELECT
      ie.idIdentificadorExterno,
      ie.sistemaOrigen,
      ie.empresaOrigen,
      ie.tipoIdentificador,
      ie.identificador
    FROM EmpleadoIdentificadoresExternos ie
    INNER JOIN Empleados ep
      ON ep.idEmpleado = ie.idEmpleado
    WHERE ie.idEmpleado = ${employeeId}
      AND ep.idEmpresa = ${companyId}
      AND ep.activo = 1
      AND ie.activo = 1
    ORDER BY ie.idIdentificadorExterno ASC;
  `;

    // EJECUTAR CONSULTAS EN PARALELO
    const [
      [rawEmployee],
      schedules,
      rawSites,
      rawDids,
      rawExternalIdentifiers
    ] = await Promise.all([
      employeePromise,
      schedulesPromise,
      allowedSitesPromise,
      didsPromise,
      externalIdentifiersPromise,
    ]);

    if (!rawEmployee) {
      throw new NotFoundException(`Empleado con id ${employeeId} no encontrado`);
    }

    // CONVERSIÓN RECURSIVA DE BIGINT A NUMBER
    const sanitizeBigInt = (obj: any): any => {
      if (obj === null || obj === undefined) return obj;
      if (typeof obj === 'bigint') return Number(obj);
      if (Array.isArray(obj)) return obj.map(item => sanitizeBigInt(item));
      if (obj instanceof Date) return obj;

      // Detecta objetos Decimal de Prisma / decimal.js
      if (typeof obj === 'object' && typeof obj.toNumber === 'function') return obj.toNumber();

      if (typeof obj === 'object') {
        const result: any = {};
        for (const [key, value] of Object.entries(obj)) result[key] = sanitizeBigInt(value);
        return result;
      }

      return obj;
    };

    // SANITIZAR RESULTADOS
    const employee = sanitizeBigInt(rawEmployee);
    const horarios = sanitizeBigInt(schedules || []);
    const sedesAsignadas = sanitizeBigInt(rawSites || []);
    const didsAutorizados = sanitizeBigInt(rawDids || []);
    const identificadoresExternos = sanitizeBigInt(rawExternalIdentifiers || []);
    const tieneSedesConfiguradas = sedesAsignadas.length > 0;

    // RESPUESTA
    return {
      ...employee,
      tieneUsuarioActivo: Boolean(employee.tieneUsuarioActivo),
      horarios,
      identificadoresExternos,
      asistencia: {
        activa: tieneSedesConfiguradas,
        ubicacionPrincipal: {
          idSite: employee.idSite,
          nombre: employee.Ubicacion,
          tipoAsistencia: employee.tipoAsistenciaUbicacionPrincipal || null,
        },
        sedesAutorizadas: sedesAsignadas,
        didsAutorizados,
      },
    };
  }

  // Método que registra un nuevo salario para el empleado
  async saveSalary(
    user: ActiveUserDto,
    companyId: number,
    employeeId: number,
    salaryData: SaveSalaryDto
  ) {
    const { idEmpleado, idTipoMoneda, idPeriodicidadPago, salarioBruto, salarioNeto, bono, fechaInicioVigencia } = salaryData;

    await this.prisma.$transaction(async (tx) => {

      // 1. Desactivamos cualquier salario anterior que esté activo
      await tx.historialSalarios.updateMany({
        where: {
          idEmpleado: employeeId,
          actual: true
        },
        data: {
          actual: false
        }
      });

      // 2. Registramos el nuevo salario como activo
      await tx.historialSalarios.create({
        data: {
          idEmpleado,
          idTipoMoneda,
          idPeriodicidadPago,
          salarioBruto,
          salarioNeto,
          bono: bono ?? 0.00,
          fechaInicio: new Date(fechaInicioVigencia),
          actual: true,
          fechaRegistro: new Date(),
          usuarioRegistro: user.uuid
        }
      });

      // 3. Registramos el movimiento en el histórico
      await tx.historicoMovimientos.create({
        data: {
          idUsuario: user.id,
          idEmpresa: companyId,
          accion: 'ACTUALIZAR',
          tablaOrigen: 'Empleados',
          idRegistro: String(idEmpleado),
          descripcion: `${user.first_name} ${user.last_name} creó un nuevo registro salarial para el empleado ${idEmpleado}`,
          fechaCreacion: new Date()
        }
      });

    });

    return { message: 'Salario registrado exitosamente' };
  }

  // Esta funcion actualiza la información general del empleado
  async updateEmployee(
    activeUser: ActiveUserDto,
    companyId: number,
    employeeId: number,
    employeeData: UpdateEmployeeGeneralDataDto,
  ) {
    try {
      // Verificar que el empleado exista y pertenezca a la empresa seleccionada.
      const employee = await this.prisma.empleados.findFirst({
        where: { idEmpleado: employeeId, idEmpresa: companyId },
      });

      if (!employee) throw new NotFoundException('Employee not found in the selected company.');

      // Construir únicamente los campos enviados en el DTO.
      const data: any = {};

      if (employeeData.nombre !== undefined) data.nombre = employeeData.nombre;
      if (employeeData.primerApellido !== undefined) data.primerApellido = employeeData.primerApellido;
      if (employeeData.segundoApellido !== undefined) data.segundoApellido = employeeData.segundoApellido;
      if (employeeData.correo !== undefined) data.correo = employeeData.correo;
      if (employeeData.telefonoMovil !== undefined) data.telefonoMovil = employeeData.telefonoMovil;
      if (employeeData.numeroEmpleado !== undefined) data.numeroEmpleado = employeeData.numeroEmpleado;
      if (employeeData.idSite !== undefined) data.idSite = employeeData.idSite;
      if (employeeData.idPuesto !== undefined) data.idPuesto = employeeData.idPuesto;
      if (employeeData.rfc !== undefined) data.rfc = employeeData.rfc;
      if (employeeData.numeroSeguroSocial !== undefined) data.numeroSeguroSocial = employeeData.numeroSeguroSocial;
      if (employeeData.curp !== undefined) data.curp = employeeData.curp;
      if (employeeData.fechaNacimiento !== undefined) data.fechaNacimiento = new Date(employeeData.fechaNacimiento);

      // Evitar hacer UPDATE vacío.
      if (Object.keys(data).length === 0) {
        return {
          message: 'No changes were provided.',
          employee,
        };
      }

      // Actualizar únicamente los campos enviados.
      const updatedEmployee = await this.prisma.empleados.update({
        where: { idEmpleado: employeeId },
        data,
      });

      const movioPuesto = employeeData.idPuesto !== undefined && employeeData.idPuesto !== employee.idPuesto;
      const movioSite = employeeData.idSite !== undefined && employeeData.idSite !== employee.idSite;
      if ((movioPuesto || movioSite) && employee.idTenant) {
        emitirHecho(this.eventos, COMMS_EVENTO_EMPLEADO, {
          tipo: 'MOVIMIENTO',
          idTenant: employee.idTenant,
          idEmpresa: companyId,
          idEmpleado: employeeId,
        });
      }

      this.logger.log(`Employee ${employeeId} general information updated by user ${activeUser?.id ?? 'unknown'}`);

      return {
        message: 'Información general del empleado actualizada correctamente.',
        employee: updatedEmployee,
      };

    } catch (error: any) {
      if (error instanceof NotFoundException || error instanceof ConflictException) throw error;

      // Manejar conflictos de UNIQUE KEY.
      if (error?.code === 'P2002') {
        this.logger.warn(`Duplicate employee data while updating employee ${employeeId}`);
        throw new ConflictException('La información introducida del empleado ya existe.');
      }

      this.logger.error(`Error updating employee ${employeeId}`, error?.stack || error);
      throw error;
    }
  }

  async updateExternalIdentifiers(
    activeUser: ActiveUserDto,
    companyId: number,
    employeeId: number,
    dto: UpdateEmployeeExternalIdentifiersDto,
  ) {
    try {
      // 1. Verificar que el empleado exista y pertenezca a la empresa seleccionada.
      const employee = await this.prisma.empleados.findFirst({
        where: { idEmpleado: employeeId, idEmpresa: companyId },
      });

      if (!employee) {
        throw new NotFoundException('Employee not found in the selected company.');
      }

      const tenantId = employee.idTenant ?? activeUser?.idTenant ?? 1;
      const incomingItems = dto.identificadores || [];

      // 2. Transacción para sincronizar los identificadores externos de forma segura
      const result = await this.prisma.$transaction(async (prisma) => {
        // Si el arreglo viene vacío, eliminamos TODOS los identificadores del empleado
        if (incomingItems.length === 0) {
          await prisma.empleadoIdentificadoresExternos.deleteMany({
            where: { idEmpleado: employeeId },
          });
          return [];
        }

        // Obtener los registros actuales en la base de datos
        const existingIdentifiers = await prisma.empleadoIdentificadoresExternos.findMany({
          where: { idEmpleado: employeeId },
        });

        // IDs que vienen en el payload con ID existente
        const incomingIds = incomingItems
          .map((item) => item.idIdentificadorExterno)
          .filter((id): id is number => id !== undefined && id !== null);

        // Identificadores que estaban guardados pero ya no vienen en la petición (para eliminarlos)
        const idsToDelete = existingIdentifiers
          .filter((ex) => !incomingIds.includes(ex.idIdentificadorExterno))
          .map((ex) => ex.idIdentificadorExterno);

        if (idsToDelete.length > 0) {
          await prisma.empleadoIdentificadoresExternos.deleteMany({
            where: {
              idIdentificadorExterno: { in: idsToDelete },
              idEmpleado: employeeId,
            },
          });
        }

        const processedIdentifiers: any = [];

        for (const item of incomingItems) {
          if (item.idIdentificadorExterno) {
            // Actualizar si ya cuenta con ID
            const updated = await prisma.empleadoIdentificadoresExternos.update({
              where: { idIdentificadorExterno: Number(item.idIdentificadorExterno) },
              data: {
                sistemaOrigen: item.sistemaOrigen,
                empresaOrigen: item.empresaOrigen,
                tipoIdentificador: item.tipoIdentificador,
                identificador: item.identificador,
              },
            });
            processedIdentifiers.push(updated);
          } else {
            // Crear o realizar upsert basado en la llave única compuesta
            const upserted = await prisma.empleadoIdentificadoresExternos.upsert({
              where: {
                idEmpleado_sistemaOrigen_empresaOrigen_tipoIdentificador: {
                  idEmpleado: employeeId,
                  sistemaOrigen: item.sistemaOrigen,
                  empresaOrigen: item.empresaOrigen,
                  tipoIdentificador: item.tipoIdentificador,
                },
              },
              update: {
                identificador: item.identificador,
                activo: true,
              },
              create: {
                idEmpleado: employeeId,
                idTenant: tenantId,
                sistemaOrigen: item.sistemaOrigen,
                empresaOrigen: item.empresaOrigen,
                tipoIdentificador: item.tipoIdentificador,
                identificador: item.identificador,
                activo: true,
              },
            });
            processedIdentifiers.push(upserted);
          }
        }

        return processedIdentifiers;
      });

      this.logger.log(`External identifiers updated for employee ${employeeId} by user ${activeUser?.id ?? 'unknown'}`);

      return {
        message: 'Identificadores externos actualizados correctamente.',
        identificadoresExternos: result,
      };

    } catch (error: any) {
      if (error instanceof NotFoundException || error instanceof ConflictException) throw error;

      if (error?.code === 'P2002') {
        this.logger.warn(`Duplicate external identifier conflict for employee ${employeeId}`);
        throw new ConflictException('Ya existe un identificador externo con la misma combinación de sistema, empresa y tipo.');
      }

      this.logger.error(`Error updating external identifiers for employee ${employeeId}`, error?.stack || error);
      throw error;
    }
  }

  // Método que obtiene a todos los empleados de la empresa
  async findAll(companyId: number) {
    const employees = await this.prisma.$queryRaw<EmployeeQueryResult[]>`
      SELECT 
        ep.idEmpleado,
        ep.nombre,
        ep.primerApellido,
        ep.segundoApellido,
        ep.curp,
        ep.rfc,
        ep.correo,
        ep.telefonoMovil,
        p.idPuesto,
        p.nombrePuesto,
        tp.idTipoPuesto,
        tp.Descripcion as TipoPuesto,
        ns.IdNivelSalario,
        ns.NombreNivel as NivelSalarioNombre,
        ns.Descripcion as NivelSalarioDescripcion, 
        ns.SalarioMinimo as NivelSalarioSalarioMinimo,
        ns.SalarioMaximo as NivelSalarioSalarioMaximo,
        emp.idEmpresa,
        emp.nombre_comercial as Empresa,
        s.idSite,
        s.Descripcion as Ubicacion,
        a.idArea,
        a.Descripcion as Area,
        hs.idHistorialSalario as idSalario,
        hs.salarioBruto,
        hs.salarioNeto,
        hs.fechaInicio as fechaInicioSalario,
        tm.idTipoMoneda,
        tm.codigo as TipoMoneda,
        cpp.idPeriodicidadPago,
        cpp.descripcion as PeriodicidadPago,
        jefe.idEmpleado as idJefeDirecto,
        jefe.nombre as nombreJefeDirecto,
        jefe.primerApellido as primerApellidoJefeDirecto,
        jefe.segundoApellido as segundoApellidoJefeDirecto
      FROM Empleados ep
      JOIN CatPuestos p ON ep.idPuesto = p.idPuesto
      JOIN CatTipoPuesto tp ON tp.idTipoPuesto = p.idTipoPuesto
      JOIN CatNivelesSalario ns ON ns.IdNivelSalario = p.IdNivelSalario
      JOIN CatAreas a ON a.idArea = p.idArea
      JOIN CatEmpresas emp ON emp.idEmpresa = ep.idEmpresa
      JOIN CatSites s ON s.idSite = ep.idSite
      LEFT JOIN HistorialSalarios hs ON hs.idEmpleado = ep.idEmpleado AND hs.actual = true
      LEFT JOIN CatTiposMoneda tm ON tm.idTipoMoneda = hs.idTipoMoneda
      LEFT JOIN CatPeriodicidadesPago cpp ON cpp.idPeriodicidadPago = hs.idPeriodicidadPago
      LEFT JOIN Empleados jefe ON ep.idJefeInmediato = jefe.idEmpleado
      WHERE ep.idEmpresa = ${companyId}
        AND ep.activo = true;
    `;
    return employees;
  }

  // Obtener a todos los empleados que ya tienen su expediente completo y que no han sido sincronizados con artemis
  // Obtener a todos los empleados que ya tienen su expediente completo
  async findAllWithCompleteFile(
    activeUser: ActiveUserDto,
    companyId: number,
    page: number,
    search: string,
    limit: number,
    withoutManager: boolean = false,
    idSite?: string,
    idPuesto?: string,
    idArea?: string,
    status: 'active' | 'inactive' | 'all' = 'active',
  ) {
    const skip = (page - 1) * limit;

    const searchCondition = condicionBusquedaColaborador(search ?? '');
    const statusCondition = buildEmployeeStatusCondition(status);

    // Condición opcional para empleados sin jefe inmediato asignado
    const withoutManagerCondition = withoutManager
      ? Prisma.sql`AND (ep.idJefeInmediato IS NULL OR ep.idJefeInmediato = 0)`
      : Prisma.empty;

    // Condición opcional para filtrar por ubicación
    const siteCondition = idSite?.trim() && !Number.isNaN(Number(idSite))
      ? Prisma.sql`AND ep.idSite = ${Number(idSite)}`
      : Prisma.empty;

    // Condición opcional para filtrar por puesto
    const positionCondition = idPuesto?.trim() && !Number.isNaN(Number(idPuesto))
      ? Prisma.sql`AND ep.idPuesto = ${Number(idPuesto)}`
      : Prisma.empty;

    // Condición opcional para filtrar por área
    const areaCondition = idArea?.trim() && !Number.isNaN(Number(idArea))
      ? Prisma.sql`AND p.idArea = ${Number(idArea)}`
      : Prisma.empty;

    // 1. Obtener registros paginados
    const employeesPromise = this.prisma.$queryRaw<any[]>`
    SELECT 
      ep.idEmpleado,
      ep.numeroEmpleado,
      ep.nombre,
      ep.primerApellido,
      ep.segundoApellido,
      ep.correo,
      ep.telefonoMovil,
      ep.activo,
      p.idPuesto,
      p.nombrePuesto,
      p.Activo AS puestoActivo,
      p.pendiente AS puestoPendiente,
      CASE
        WHEN p.idPuesto IS NULL THEN 'SIN_PUESTO'
        WHEN p.Activo = 1 THEN 'ACTIVO'
        WHEN p.pendiente = 1 THEN 'PENDIENTE'
        ELSE 'INACTIVO'
      END AS puestoEstatus,
      a.idArea,
      a.Descripcion AS area,
      s.idSite,
      s.Descripcion AS site,
      ex.idEstatus,
      ex.fechaActualizacion AS fechaExpedienteCompleto,
      ep.artemisUserId, 
      ep.artemisSyncedAt, 
      ep.idJefeInmediato
    FROM Empleados ep
    LEFT JOIN CatPuestos p ON p.idPuesto = ep.idPuesto
    LEFT JOIN CatAreas a ON a.idArea = p.idArea
    LEFT JOIN CatSites s ON s.idSite = ep.idSite
    INNER JOIN Expedientes ex ON ex.idEmpleado = ep.idEmpleado
    WHERE ep.idEmpresa = ${companyId}
      AND ep.idTenant = ${activeUser.idTenant}
      ${statusCondition}
      -- AND ex.idEstatus = 4
      ${searchCondition}
      ${withoutManagerCondition}
      ${siteCondition}
      ${positionCondition}
      ${areaCondition}
    ORDER BY ep.nombre ASC
    LIMIT ${limit} OFFSET ${skip};
  `;

    // 2. Obtener el total y los no sincronizados en la misma consulta
    const metricsPromise = this.prisma.$queryRaw<{ total: number | bigint; unassignedSync: number | bigint }[]>`
    SELECT 
      COUNT(ep.idEmpleado) AS total,
      SUM(
        CASE 
          WHEN (ep.artemisUserId IS NULL OR ep.artemisUserId = '') 
            OR ep.artemisSyncedAt IS NULL 
          THEN 1 
          ELSE 0 
        END
      ) AS unassignedSync
    FROM Empleados ep
    LEFT JOIN CatPuestos p ON p.idPuesto = ep.idPuesto
    INNER JOIN Expedientes ex ON ex.idEmpleado = ep.idEmpleado
    WHERE ep.idEmpresa = ${companyId}
      AND ep.idTenant = ${activeUser.idTenant}
      ${statusCondition}
      -- AND ex.idEstatus = 4
      ${searchCondition}
      ${withoutManagerCondition}
      ${siteCondition}
      ${positionCondition}
      ${areaCondition}
  `;

    // Ejecución paralela
    const [employees, metricsResult] = await Promise.all([
      employeesPromise,
      metricsPromise,
    ]);

    const data = employees.map((employee) => ({
      ...employee,
      activo: Boolean(employee.activo),
      puestoActivo: employee.idPuesto ? Boolean(employee.puestoActivo) : null,
      puestoPendiente: employee.idPuesto ? Boolean(employee.puestoPendiente) : null,
    }));

    const total = Number(metricsResult[0]?.total ?? 0);
    const pendingSyncCount = Number(metricsResult[0]?.unassignedSync ?? 0);
    const totalPages = Math.ceil(total / limit) || 1;

    return {
      data,
      total,
      currentPage: page,
      totalPages,
      syncStats: {
        pendingSyncCount,
        isFullySynced: total > 0 && pendingSyncCount === 0,
      },
    };
  }

  // Método que sincroniza todos los empleados pendientes de la empresa con artemis
  async syncAllPendingToArtemis(activeUser: ActiveUserDto, companyId: number) {
    const pendingEmployees = await this.prisma.empleados.findMany({
      where: {
        idEmpresa: companyId,
        idTenant: activeUser.idTenant,
        activo: true,
        OR: [
          { artemisUserId: null },
          { artemisUserId: '' },
          { artemisSyncedAt: null },
        ],
      },
    });

    if (pendingEmployees.length === 0) {
      return { message: 'No hay empleados pendientes de sincronizar.', synced: 0 };
    }

    const activeArtemisIntegration = await this.prisma.integraciones.findFirst({
      where: {
        idEmpresa: companyId,
        isConnected: true,
        CatIntegracionesProvedores: {
          name: 'Artemis',
          type: 'workforce',
          isActive: true,
        },
      },
      include: {
        CatIntegracionesProvedores: true,
      },
    });

    if (!activeArtemisIntegration) {
      throw new BadRequestException('La empresa no cuenta con una integración de Artemis activa.');
    }

    const providerId = activeArtemisIntegration.providerId;
    const artemisProvider = await this.integrationFactory.getProvider(providerId);

    let syncedCount = 0;
    const errors: Array<{ idEmpleado: number; error: string }> = [];

    // Procesamiento secuencial para evitar deadlocks de folios/consecutivos en Artemis
    for (const employee of pendingEmployees) {
      try {
        const [schedules, bankDetails, salaryInfo, address] = await Promise.all([
          this.prisma.horariosEmpleado.findMany({ where: { idEmpleado: employee.idEmpleado } }),
          this.prisma.datosBancarios.findFirst({ where: { idEmpleado: employee.idEmpleado } }),
          this.prisma.historialSalarios.findFirst({ where: { idEmpleado: employee.idEmpleado, actual: true } }),
          this.prisma.domicilioEmpleado.findFirst({ where: { idEmpleado: employee.idEmpleado } }),
        ]);

        const employeeData = {
          externalEmployeeId: employee.numeroEmpleado,
          name: employee.nombre,
          lastName: employee.primerApellido,
          motherLastName: employee.segundoApellido,
          idGenero: employee.idGenero, // Se agrega para que mapGenderToArtemis reciba el valor correcto
          email: employee.correo,
          phone: employee.telefonoMovil,
          rfc: employee.rfc,
          curp: employee.curp,
          nss: employee.numeroSeguroSocial,
          startDate: employee.FechaRegistro,
          birthDate: employee.fechaNacimiento,
          schedules,
          bankDetails,
          salaryInfo,
          address,
        };

        const response = await artemisProvider.syncSingleEmployee(companyId, employeeData);

        await this.prisma.empleados.update({
          where: { idEmpleado: employee.idEmpleado },
          data: {
            artemisUserId: response.artemisUserId,
            artemisSyncedAt: new Date(),
          },
        });

        syncedCount++;
      } catch (err: any) {
        this.logger.error(`Error sincronizando empleado ID ${employee.idEmpleado}: ${err.message}`);
        errors.push({
          idEmpleado: employee.idEmpleado,
          error: err.message,
        });
      }
    }

    return {
      message: `Sincronización finalizada. Éxitos: ${syncedCount}, Fallos: ${errors.length}`,
      total: pendingEmployees.length,
      synced: syncedCount,
      failed: errors.length,
      errors: errors.length > 0 ? errors : undefined,
    };
  }

  async updateSchedule(activeUser: ActiveUserDto, companyId: number, employeeId: number, dto: UpdateEmployeeScheduleDto,) {
    // Validar existencia del empleado dentro de la empresa
    const employee = await this.prisma.empleados.findFirst({
      where: {
        idEmpleado: employeeId,
        idEmpresa: companyId,
        idTenant: activeUser.idTenant,
      },
    });

    if (!employee) {
      throw new NotFoundException(`Empleado con ID ${employeeId} no fue encontrado en esta empresa`);
    }

    return await this.prisma.$transaction(async (tx) => {
      let idModalidad = dto.idModalidadHorario;
      if (!idModalidad) {
        const modalidadRecord = await tx.catModalidad.findFirst({
          where: {
            Descripcion: {
              equals: dto.ModalidadHorario.trim(),
            },
          },
        });
        if (modalidadRecord) {
          idModalidad = modalidadRecord.idModalidad;
        }
      }

      await tx.empleados.update({
        where: { idEmpleado: employeeId },
        data: {
          ...(idModalidad ? { idModalidad: idModalidad } : {}),
        },
      });

      // Eliminamos los horarios anteriores del empleado y creamos la lista actualizada
      await tx.horariosEmpleado.deleteMany({
        where: { idEmpleado: employeeId },
      });

      if (dto.horarios && dto.horarios.length > 0) {
        await tx.horariosEmpleado.createMany({
          data: dto.horarios.map((h) => ({
            idEmpleado: employeeId,
            DiaSemana: h.DiaSemana,
            HoraEntrada: new Date(h.HoraEntrada),
            HoraSalida: new Date(h.HoraSalida),
            Modalidad: h.Modalidad,
          })),
        })
      }

      // Registramos el movimiento en el historico
      await tx.historicoMovimientos.create({
        data: {
          idUsuario: activeUser.id,
          idEmpresa: companyId,
          accion: 'ACTUALIZAR',
          tablaOrigen: 'Empleados',
          idRegistro: String(employeeId),
          descripcion: `El usuario ${activeUser.username} actualizó el horario laboral del empleado ${employee.numeroEmpleado}`,
          fechaCreacion: new Date()
        }
      });

      return {
        message: 'Horario laboral y modalidad actualizados correctamente',
        idEmpleado: employeeId,
      };
    });
  }

  // Endpoint para obtener las sedes con asistencia configurada
  async getLocationsForAttendance(
    companyId: number,
    user: ActiveUserDto,
    employeeId: number,
  ) {
    // 1. Obtener la sede asignada al empleado
    const employee = await this.prisma.empleados.findFirst({
      where: {
        idEmpleado: employeeId,
        idEmpresa: companyId,
        idTenant: user.idTenant,
        activo: true,
      },
      select: {
        idSite: true,
      },
    });

    // 2. Obtener el catálogo de sedes con asistencia configurada
    const locations = await this.prisma.catSites.findMany({
      where: {
        idEmpresa: companyId,
        idTenant: user.idTenant,
        Activo: true,
        TipoAsistencia: { not: null },
      },
      select: {
        idSite: true,
        Descripcion: true,
        TipoAsistencia: true,
        CatSitesDids: {
          where: { Activo: true },
          select: {
            idSiteDid: true,
            Did: true,
            Descripcion: true,
          },
        },
      },
      orderBy: {
        Descripcion: 'asc',
      },
    });

    // 3. Ajustar EsPrincipal según la sede asignada al empleado
    return locations.map((site) => ({
      ...site,
      EsPrincipal:
        employee?.idSite != null &&
        site.idSite === employee.idSite,
    }));
  }


  // Actualización de configuración de sedes y excepciones de DIDs
  async updateAttendanceConfig(
    user: ActiveUserDto,
    companyId: number,
    employeeId: number,
    dto: UpdateAttendanceConfigDto,
  ) {
    if (!user.idTenant) {
      throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
    }

    const employeeExists = await this.prisma.empleados.findFirst({
      where: {
        idEmpleado: employeeId,
        idEmpresa: companyId,
        idTenant: user.idTenant,
      },
    });
    if (!employeeExists) {
      throw new NotFoundException('El empleado especificado no existe para esta empresa.');
    }

    const sedes = dto.sedes || [];
    const excepcionesDids = dto.excepcionesDids || [];
    const selectedSiteIds = sedes.map((s) => s.idSite);

    return this.prisma.$transaction(async (tx: any) => {
      const relSitesModel = tx.relEmpleadosSites || tx.RelEmpleadosSites;
      const relExcepcionesModel = tx.relEmpleadosDidsExcepciones || tx.RelEmpleadosDidsExcepciones;

      // 1. Eliminar sedes que fueron desmarcadas
      await relSitesModel.deleteMany({
        where: {
          idEmpleado: employeeId,
          idEmpresa: companyId,
          idSite: { notIn: selectedSiteIds },
        },
      });

      // 2. Insertar o actualizar sedes seleccionadas
      for (const sede of sedes) {
        const existing = await relSitesModel.findFirst({
          where: {
            idEmpleado: employeeId,
            idSite: sede.idSite,
          },
        });

        if (existing) {
          await relSitesModel.update({
            where: { idEmpleadoSite: existing.idEmpleadoSite },
            data: {
              MetodoAsistencia: sede.metodoAsistencia || null,
              Activo: true,
            },
          });
        } else {
          await relSitesModel.create({
            data: {
              idTenant: user.idTenant,
              idEmpresa: companyId,
              idEmpleado: employeeId,
              idSite: sede.idSite,
              MetodoAsistencia: sede.metodoAsistencia || null,
              Activo: true,
              FechaAsignacion: new Date(),
            },
          });
        }
      }

      // 3. Sincronizar excepciones de DIDs (recreación limpia)
      await relExcepcionesModel.deleteMany({
        where: {
          idEmpleado: employeeId,
          idEmpresa: companyId,
        },
      });

      if (excepcionesDids.length > 0) {
        await relExcepcionesModel.createMany({
          data: excepcionesDids.map((exc) => ({
            idTenant: user.idTenant,
            idEmpresa: companyId,
            idEmpleado: employeeId,
            idSite: exc.idSite ?? null,
            Did: exc.did.trim(),
            TipoExcepcion: exc.tipoExcepcion, // 'BLOQUEADO' | 'EXTRA'
            Activo: true, // La regla de excepción se guarda activa
            FechaRegistro: new Date(),
          })),
        });
      }

      return {
        success: true,
        message: 'Configuración de asistencia actualizada correctamente',
      };
    });
  }

  // Obtiene la lista de colaboradores disponibles para ser jefe inmediato según el puesto.
  async getImmediateBossOptions(
    companyId: number,
    positionId: number,
    user: ActiveUserDto,
  ) {
    if (!user.idTenant) throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');

    // Buscamos el puesto para conocer el ID del puesto superior / jefe configurado
    const puesto = await this.prisma.catPuestos.findFirst({
      where: {
        idPuesto: positionId,
        idEmpresa: companyId,
        idTenant: user.idTenant,
      },
      select: {
        idPuesto: true,
        NombrePuesto: true,
        idJefeInmediato: true,
      },
    });

    if (!puesto) throw new NotFoundException('El puesto indicado no existe.');

    // Si el puesto no tiene configurado un puesto jefe superior (es puesto raíz)
    if (!puesto.idJefeInmediato || puesto.idJefeInmediato === 0) return [];

    // Buscamos a los empleados activos que ocupan ese puesto superior
    const bossEmployees = await this.prisma.empleados.findMany({
      where: {
        idEmpresa: companyId,
        idTenant: user.idTenant,
        idPuesto: puesto.idJefeInmediato,
        activo: true,
      },
      select: {
        idEmpleado: true,
        nombre: true,
        primerApellido: true,
        segundoApellido: true,
      },
      orderBy: {
        nombre: 'asc',
      },
    });

    const imediatePosition = await this.prisma.catPuestos.findFirst({
      where: {
        idTenant: user.idTenant,
        idEmpresa: companyId,
        idPuesto: puesto.idJefeInmediato,
      },
      select: {
        NombrePuesto: true,
      },
    });

    return bossEmployees.map((b) => ({
      idEmpleado: b.idEmpleado,
      nombreCompleto: [b.nombre, b.primerApellido, b.segundoApellido].filter(Boolean).join(' '),
      puesto: imediatePosition?.NombrePuesto || 'Puesto no asignado',
    }));
  }

  // Actualiza el idJefeInmediato del empleado.
  async updateEmployeeImmediateBoss(
    companyId: number,
    employeeId: number,
    immediateBossId: number,
    user: ActiveUserDto,
  ) {
    if (!user.idTenant) throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');

    // Validar que el empleado no sea su propio jefe
    if (employeeId === immediateBossId) {
      throw new BadRequestException('Un empleado no puede asignarse a sí mismo como su propio jefe inmediato.');
    }

    // Validar que el empleado objetivo exista en la empresa y tenant
    const employee = await this.prisma.empleados.findFirst({
      where: {
        idEmpleado: employeeId,
        idEmpresa: companyId,
        idTenant: user.idTenant,
        activo: true,
      },
      select: { idEmpleado: true, nombre: true, primerApellido: true, idJefeInmediato: true },
    });

    if (!employee) throw new NotFoundException('Empleado no encontrado.');

    // Validar que el jefe inmediato seleccionado exista y esté activo en la misma empresa
    const boss = await this.prisma.empleados.findFirst({
      where: {
        idEmpleado: immediateBossId,
        idEmpresa: companyId,
        idTenant: user.idTenant,
        activo: true,
      },
      select: { idEmpleado: true, nombre: true, primerApellido: true },
    });

    if (!boss) {
      throw new NotFoundException('El colaborador seleccionado como jefe inmediato no existe o no está activo.');
    }

    // 4. Actualizar el registro del empleado
    await this.prisma.$executeRaw`
      UPDATE Empleados
      SET idJefeInmediato = ${immediateBossId}
      WHERE idEmpleado = ${employeeId}
        AND idEmpresa = ${companyId}
        AND idTenant = ${user.idTenant};
    `;

    if (employee.idJefeInmediato !== immediateBossId) {
      emitirHecho(this.eventos, COMMS_EVENTO_EMPLEADO, {
        tipo: 'MOVIMIENTO',
        idTenant: user.idTenant,
        idEmpresa: companyId,
        idEmpleado: employeeId,
      });
    }

    return {
      success: true,
      message: `Jefe inmediato asignado correctamente a ${employee.nombre} ${employee.primerApellido}.`,
    };
  }

  async findSubordinates(
    activeUser: ActiveUserDto,
    companyId: number,
  ): Promise<SubordinateResponse[]> {
    const employee = await this.prisma.empleados.findFirst({
      where: {
        idUsuario: activeUser.uuid,
        idEmpresa: companyId,
        idTenant: activeUser.idTenant,
        activo: true,
      },
    });

    if (!employee) {
      throw new NotFoundException('La persona que está consultando no tiene un registro de empleado activo.');
    }

    const rawSubordinates = await this.prisma.$queryRaw<any[]>`
      WITH RECURSIVE SubordinatesTree AS (
        -- Caso base: Subordinados directos (Nivel 1)
        SELECT 
          e.idEmpleado,
          e.nombre,
          e.primerApellido,
          e.segundoApellido,
          e.numeroEmpleado,
          e.idJefeInmediato,
          e.idPuesto,
          1 AS nivelJerarquico
        FROM Empleados e
        WHERE e.idJefeInmediato = ${employee.idEmpleado}
          AND e.idEmpresa = ${companyId}
          AND e.idTenant = ${activeUser.idTenant}
          AND e.activo = 1

        UNION ALL

        -- Paso recursivo: Subordinados de los subordinados (Nivel 2, 3...)
        SELECT 
          sub.idEmpleado,
          sub.nombre,
          sub.primerApellido,
          sub.segundoApellido,
          sub.numeroEmpleado,
          sub.idJefeInmediato,
          sub.idPuesto,
          CAST(st.nivelJerarquico + 1 AS UNSIGNED) AS nivelJerarquico
        FROM Empleados sub
        INNER JOIN SubordinatesTree st ON sub.idJefeInmediato = st.idEmpleado
        WHERE sub.idEmpresa = ${companyId}
          AND sub.idTenant = ${activeUser.idTenant}
          AND sub.activo = 1
      )
      SELECT 
        st.idEmpleado,
        st.nombre,
        st.primerApellido,
        st.segundoApellido,
        st.numeroEmpleado,
        st.idJefeInmediato,
        st.idPuesto,
        p.NombrePuesto AS nombrePuesto,
        st.nivelJerarquico
      FROM SubordinatesTree st
      LEFT JOIN CatPuestos p ON st.idPuesto = p.idPuesto
      ORDER BY st.nivelJerarquico ASC, st.nombre ASC;
    `;

    // Mapeamos para garantizar que cualquier BigInt se serialice como Number estándar
    return rawSubordinates.map((sub) => ({
      idEmpleado: Number(sub.idEmpleado),
      nombre: sub.nombre,
      primerApellido: sub.primerApellido,
      segundoApellido: sub.segundoApellido,
      numeroEmpleado: sub.numeroEmpleado,
      idJefeInmediato: sub.idJefeInmediato !== null ? Number(sub.idJefeInmediato) : null,
      idPuesto: sub.idPuesto !== null ? Number(sub.idPuesto) : null,
      nombrePuesto: sub.nombrePuesto,
      nivelJerarquico: Number(sub.nivelJerarquico),
    }));
  }

  async exportEmployees(
    activeUser: ActiveUserDto,
    companyId: number,
    filters: {
      search?: string;
      activo?: string;
      fechaDesde?: string;
      fechaHasta?: string;
      withoutManager?: boolean;
      idSite?: string;
      idPuesto?: string;
      idArea?: string;
    },
  ): Promise<Buffer> {
    const where: any = {
      idEmpresa: companyId,
    };

    if (filters.activo === 'true') where.activo = true;
    if (filters.activo === 'false') where.activo = false;

    if (filters.withoutManager) {
      where.idJefeInmediato = null;
    }

    if (filters.idSite) {
      const siteId = Number(filters.idSite);
      if (!Number.isNaN(siteId)) where.idSite = siteId;
    }

    if (filters.idPuesto) {
      const puestoId = Number(filters.idPuesto);
      if (!Number.isNaN(puestoId)) where.idPuesto = puestoId;
    }

    if (filters.idArea) {
      const areaId = Number(filters.idArea);
      if (!Number.isNaN(areaId)) {
        where.CatPuestos = {
          ...where.CatPuestos,
          idArea: areaId,
        };
      }
    }

    const esFecha = (f?: string) => !!f && /^\d{4}-\d{2}-\d{2}$/.test(f);
    if (esFecha(filters.fechaDesde) || esFecha(filters.fechaHasta)) {
      where.fechaIngreso = {
        ...(esFecha(filters.fechaDesde) && { gte: new Date(`${filters.fechaDesde}T00:00:00.000Z`) }),
        ...(esFecha(filters.fechaHasta) && { lte: new Date(`${filters.fechaHasta}T23:59:59.999Z`) }),
      };
    }

    if (filters.search?.trim()) {
      const term = filters.search.trim();
      where.OR = [
        { numeroEmpleado: { contains: term } },
        { nombre: { contains: term } },
        { primerApellido: { contains: term } },
        { segundoApellido: { contains: term } },
        { correo: { contains: term } },
        { telefonoMovil: { contains: term } },
        { CatPuestos: { NombrePuesto: { contains: term } } },
      ];
    }

    const employees = await this.prisma.empleados.findMany({
      where,
      include: {
        CatPuestos: {
          select: {
            NombrePuesto: true,
            idArea: true,
          },
        },
      },
      orderBy: [
        { primerApellido: 'asc' },
        { segundoApellido: 'asc' },
        { nombre: 'asc' },
      ],
    });

    // Ubicaciones (CatSites)
    const siteIds = Array.from(
      new Set(
        employees
          .map((e: any) => e.idSite)
          .filter((id: number | null | undefined): id is number => typeof id === 'number'),
      ),
    );

    const sitesMap = new Map<number, string>();
    if (siteIds.length > 0) {
      const sites = await this.prisma.catSites.findMany({
        where: { idSite: { in: siteIds } },
        select: { idSite: true, Descripcion: true },
      });
      sites.forEach((s: any) => sitesMap.set(s.idSite, s.Descripcion));
    }

    // Áreas (CatAreas)
    const areaIds = Array.from(
      new Set(
        employees
          .map((e: any) => e.CatPuestos?.idArea)
          .filter((id: number | null | undefined): id is number => typeof id === 'number'),
      ),
    );

    const areasMap = new Map<number, string>();
    if (areaIds.length > 0) {
      const areas = await this.prisma.catAreas.findMany({
        where: { idArea: { in: areaIds } },
        select: { idArea: true, Descripcion: true },
      });
      areas.forEach((a: any) => areasMap.set(a.idArea, a.Descripcion));
    }

    type EmployeeExport = (typeof employees)[number];

    const formatFecha = (fecha: Date | null) => {
      if (!fecha) return '';
      const [anio, mes, dia] = new Date(fecha).toISOString().split('T')[0].split('-');
      return `${dia}/${mes}/${anio}`;
    };

    const columns: ExcelColumn<EmployeeExport>[] = [
      { header: 'Número de Empleado', key: 'numeroEmpleado', width: 20, value: (e) => e.numeroEmpleado ?? '' },
      { header: 'Empleado', key: 'nombreCompleto', width: 34, value: (e) => [e.nombre, e.primerApellido, e.segundoApellido].filter(Boolean).join(' ').trim() },
      { header: 'Puesto', key: 'puesto', width: 28, value: (e) => e.CatPuestos?.NombrePuesto ?? '' },
      { header: 'Área', key: 'area', width: 24, value: (e) => (e.CatPuestos?.idArea ? (areasMap.get(e.CatPuestos.idArea) ?? '') : '') },
      { header: 'Ubicación', key: 'ubicacion', width: 26, value: (e) => (e.idSite ? (sitesMap.get(e.idSite) ?? '') : '') },
      { header: 'Correo', key: 'correo', width: 30, value: (e) => e.correo ?? '' },
      { header: 'Teléfono', key: 'telefono', width: 18, value: (e) => e.telefonoMovil || e.telefonoLocal || '' },
      { header: 'CURP', key: 'curp', width: 22, value: (e) => e.curp ?? '' },
      { header: 'RFC', key: 'rfc', width: 18, value: (e) => e.rfc ?? '' },
      { header: 'NSS', key: 'nss', width: 18, value: (e) => e.numeroSeguroSocial ?? '' },
      { header: 'Estatus', key: 'estatus', width: 12, value: (e) => (e.activo ? 'Activo' : 'Inactivo') },
      { header: 'Fecha de Ingreso', key: 'fechaIngreso', width: 18, value: (e) => formatFecha(e.fechaIngreso) },
    ];

    return this.excelExportService.generate({
      sheetName: 'Empleados',
      columns,
      rows: employees,
    });
  }
}