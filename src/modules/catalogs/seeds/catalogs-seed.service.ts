import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';

@Injectable()
export class CatalogsSeedService implements OnModuleInit {
    private readonly logger = new Logger(CatalogsSeedService.name);

    constructor(private prisma: PrismaService) { }

    async onModuleInit() {
        this.logger.log('Sembrando catálogos estáticos...');
        try {
            await this.seedIntegrationsProviders(); /** CatIntegracionesProvedores */
            await this.seedNotificationsChannels(); /** CatCanalesNotificaciones */
            await this.seedNotificationsTypes(); /** CatTipoNotificacion */
            await this.seedNotificationTypeChannels(); /** NotificacionTipoCanales */
            await this.seedDocumentsStatus(); /** CatEstatusDocumentos */
            await this.seedInterviewStatus(); /** CatEstatusEntrevista */
            await this.seedRecordStatus(); /** CatEstatusExpedientes */
            await this.seedVacantStatus(); /** CatEstatusVacante */
            await this.seedPostulationStatus(); /** CatEstatusPostulacion */
            await this.seedGender(); /** CatGenero */
            await this.seedLanguages(); /** CatIdiomas */
            await this.seedModalities(); /** CatModalidad */
            await this.seedLevels(); /** CatNivel */
            await this.seedHiringTypes(); /** CatTipoContratacion */
            await this.seedCourseTypes(); /** CatTipoCurso */
            await this.seedPositionTypes(); /** CatTipoPuesto */
            await this.seedPublicationTypes(); /** CatTiposPublicacion */
            await this.seedEducationLevels(); /** CatEscolaridad */
            await this.seedMaritalStatus(); /** CatEstadoCivil */
            // await this.seedSalaryLevels(); /** CatNivelesSalario */
            await this.seedTiposUbicacion(); /** CatTiposUbicacion */
            await this.seedEstatusSolicitudPuesto(); /** CatEstatusSolicitudPuesto */
            await this.seedEstatusContratos(); /** CatEstatusContratos */
            await this.seedTiposMoneda(); /** CatTiposMoneda */
            await this.seedPeriodicidadesPago(); /** CatPeriodicidadesPago */
            await this.seedPlantillasNotificaciones(); /** PlantillasNotificaciones */
            await this.seedModulosFlujo(); /** CatModuloFlujo (debe ir antes por FK) */
            await this.seedTiposMovimiento(); /** CatTipoMovimiento */
            await this.seedCamposPlantilla(); // CatCamposPlantilla
            this.logger.log('Sembrado de catálogos completado.');
        } catch (error) {
            this.logger.error('Error al sembrar catálogos:', error);
        }
    }

    // Seeds initial communication providers into the database.
    private async seedIntegrationsProviders() {
        const medios = [
            { id: 1, code: 'ZOOM', name: 'Zoom', type: 'communication', isActive: true },
            { id: 2, code: 'MEET', name: 'Meet', type: 'communication', isActive: true },
            { id: 3, code: 'TEAMS', name: 'Teams', type: 'communication', isActive: true },
            { id: 4, code: 'OPENAI', name: 'OpenAI', type: 'ai', isActive: true },
            { id: 5, code: 'GEMINI', name: 'Gemini', type: 'ai', isActive: true },
            { id: 6, code: 'CLAUDE', name: 'Claude', type: 'ai', isActive: true },
            { id: 7, code: 'ARTEMIS', name: 'Artemis', type: 'workforce', isActive: true },
            { id: 8, code: 'ZKBIO', name: 'Biométricos ZKBio', type: 'workforce', isActive: true },
            { id: 9, code: 'ELEVENLABS', name: 'ElevenLabs', type: 'ai', isActive: true },
        ];

        for (const medio of medios) {
            await this.prisma.$queryRaw`
                INSERT INTO CatIntegracionesProvedores (id, code, name, type, isActive)
                VALUES (${medio.id}, ${medio.code}, ${medio.name}, ${medio.type}, ${medio.isActive})
                ON DUPLICATE KEY UPDATE name = VALUES(name), type = VALUES(type), isActive = VALUES(isActive);
            `;
        }
    }

    // Seeds initial notification channels into the database.
    private async seedNotificationsChannels() {
        const channels = [
            { id: 1, code: 'EMAIL', description: 'Notificaciones por correo electrónico', activo: true },
            { id: 2, code: 'WHATSAPP', description: 'Notificaciones por WhatsApp', activo: true },
            { id: 3, code: 'SMS', description: 'Notificaciones por mensaje de texto', activo: true },
            { id: 4, code: 'SOCKETS', description: 'Notificaciones en tiempo real dentro de la plataforma', activo: true },
        ]

        for (const channel of channels) {
            await this.prisma.$queryRaw`
                INSERT INTO CatCanalesNotificaciones (id, code, description, activo)
                VALUES (${channel.id}, ${channel.code}, ${channel.description}, ${channel.activo})
                ON DUPLICATE KEY UPDATE description = VALUES(description), activo = VALUES(activo);
            `;
        }
    }

    // Seeds initial notification types into the database.
    private async seedNotificationsTypes() {
        const notificationsTypes = [
            { id: 1, code: '2FA', description: 'Notificación de verificación de dos pasos', activo: true },
            { id: 2, code: 'POSITION_STATUS_UPDATE', description: 'Notificación de actualización del estado de la posición', activo: true },
            { id: 3, code: 'INTERVIEW_SCHEDULED', description: 'Notificación de programación de entrevista', activo: true },
            { id: 4, code: 'LINK_CREATED', description: 'Notificación de creación de empleado y envio de link', activo: true },
            { id: 5, code: 'POSITION_REQUEST_STATUS_UPDATE', description: 'Notificación de actualización del estado de la solicitud de posición', activo: true },
            { id: 6, code: 'POSITION_REQUEST_CREATED', description: 'Notificación de creación de solicitud de posición', activo: true },
            { id: 7, code: 'REQUISITION_CREATED', description: 'Notificación de creación de requisición', activo: true },
            { id: 8, code: 'REQUISITION_APPROVED_BY_MANAGER', description: 'Notificación de aprobación de requisición por parte del manager', activo: true },
            { id: 9, code: 'REQUISITION_APPROVED_BY_MANAGER_TO_RH', description: 'Notificación de aprobación de requisición por parte del manager a Recursos Humanos', activo: true },
            { id: 10, code: 'REQUISITION_APPROVED_BY_RH', description: 'Notificación de aprobación de requisición por parte de Recursos Humanos', activo: true },
            { id: 11, code: 'INTERVIEW_SCHEDULED_INTERVIEWER', description: 'Notificación de programación de entrevista al entrevistador', activo: true },
            { id: 12, code: 'INTERVIEW_RESCHEDULED', description: 'Notificación de reprogramación de entrevista', activo: true },
            { id: 13, code: 'INTERVIEW_RESCHEDULED_INTERVIEWER', description: 'Notificación de reprogramación de entrevista al entrevistador', activo: true },
            { id: 14, code: 'DOCUMENT_REJECTED', description: 'Notificación de rechazo de documentación', activo: true },
            { id: 15, code: 'CONTRACT_SIGN', description: 'Notificación que se le envía al empleado para que firme su contrato', activo: true },
            { id: 16, code: 'CONTRACT_SIGN_TOKEN', description: 'Notificación con token para firmar contrato', activo: true },
            { id: 17, code: 'STAFF_REDUCTION_DOCUMENT_SIGN', description: 'Notificación con token para firmar documento de baja', activo: true },
            { id: 18, code: 'RECRUITMENT_DOCUMENT_SIGN', description: 'Notificación con token para firmar una carta oferta', activo: true },
            { id: 19, code: 'RECRUITMENT_DOCUMENT_READ', description: 'Notificación para leer una carta oferta', activo: true },
            { id: 20, code: 'USER_CREATED', description: 'Notificación para enviar al usuario sus credenciales de acceso.', activo: true },
            { id: 21, code: 'COMUNICADO', description: 'Comunicados de la plataforma', activo: true },
            { id: 22, code: 'AVISO', description: 'Avisos de la plataforma', activo: true },
            { id: 23, code: 'RECORDATORIO', description: 'Recordatorios de la plataforma', activo: true },
            { id: 24, code: 'APROBACION', description: 'Aprobación de la plataforma', activo: true },
            { id: 25, code: 'CELEBRACION', description: 'Celebración de la plataforma', activo: true },
            { id: 26, code: 'SISTEMA', description: 'Notificación del sistema', activo: true },
        ]

        for (const notificationType of notificationsTypes) {
            await this.prisma.$queryRaw`
                INSERT INTO CatTipoNotificacion (id, code, description, activo)
                VALUES (${notificationType.id}, ${notificationType.code}, ${notificationType.description}, ${notificationType.activo})
                ON DUPLICATE KEY UPDATE description = VALUES(description), activo = VALUES(activo);
            `;
        }
    }

    // Seeds notification types and channels mapping into the database.
    private async seedNotificationTypeChannels() {
        const typeChannels = [
            // --- 1. 2FA (Verificación de dos pasos) ---
            { id: 1, notification_type_id: 1, channel_id: 1, enabled: true }, // Email
            { id: 2, notification_type_id: 1, channel_id: 2, enabled: false }, // WhatsApp (true)
            { id: 3, notification_type_id: 1, channel_id: 3, enabled: true }, // SMS
            { id: 4, notification_type_id: 1, channel_id: 4, enabled: false }, // Sockets
            // --- 2. POSITION_STATUS_UPDATE (Actualización de vacante) ---
            { id: 5, notification_type_id: 2, channel_id: 1, enabled: true }, // Email
            { id: 6, notification_type_id: 2, channel_id: 2, enabled: false }, // WhatsApp (true)
            { id: 7, notification_type_id: 2, channel_id: 3, enabled: false }, // SMS
            { id: 8, notification_type_id: 2, channel_id: 4, enabled: true }, // Sockets
            // --- 3. INTERVIEW_SCHEDULED (Programación de entrevista) ---
            { id: 9, notification_type_id: 3, channel_id: 1, enabled: true }, // Email
            { id: 10, notification_type_id: 3, channel_id: 2, enabled: false }, // WhatsApp (true)
            { id: 11, notification_type_id: 3, channel_id: 3, enabled: false }, // SMS
            { id: 12, notification_type_id: 3, channel_id: 4, enabled: false }, // Sockets
            // --- 4. CREDENTIALS_CREATED (Creación de cuenta/credenciales) ---
            { id: 13, notification_type_id: 4, channel_id: 1, enabled: true }, // Email
            { id: 14, notification_type_id: 4, channel_id: 2, enabled: false }, // WhatsApp (true)
            { id: 15, notification_type_id: 4, channel_id: 3, enabled: false }, // SMS
            { id: 16, notification_type_id: 4, channel_id: 4, enabled: false }, // Sockets
            // --- 5. POSITION_REQUEST_STATUS_UPDATE (Actualización del estado de la solicitud de posición) ---
            { id: 17, notification_type_id: 5, channel_id: 1, enabled: true }, // Email
            { id: 18, notification_type_id: 5, channel_id: 2, enabled: false }, // WhatsApp
            { id: 19, notification_type_id: 5, channel_id: 3, enabled: false }, // SMS
            { id: 20, notification_type_id: 5, channel_id: 4, enabled: true }, // Sockets
            // --- 6. POSITION_REQUEST_CREATED (Creación de solicitud de posición) ---
            { id: 21, notification_type_id: 6, channel_id: 1, enabled: false }, // Email
            { id: 22, notification_type_id: 6, channel_id: 2, enabled: false }, // WhatsApp
            { id: 23, notification_type_id: 6, channel_id: 3, enabled: false }, // SMS
            { id: 24, notification_type_id: 6, channel_id: 4, enabled: true }, // Sockets
            // --- 7. REQUISITION_CREATED (Creación de requisición) ---
            { id: 25, notification_type_id: 7, channel_id: 1, enabled: true }, // Email
            { id: 26, notification_type_id: 7, channel_id: 2, enabled: false }, // WhatsApp
            { id: 27, notification_type_id: 7, channel_id: 3, enabled: false }, // SMS
            { id: 28, notification_type_id: 7, channel_id: 4, enabled: true }, // Sockets
            // --- 8. REQUISITION_APPROVED_BY_MANAGER (Aprobación de requisición por parte del manager) ---
            { id: 29, notification_type_id: 8, channel_id: 1, enabled: true }, // Email
            { id: 30, notification_type_id: 8, channel_id: 2, enabled: false }, // WhatsApp
            { id: 31, notification_type_id: 8, channel_id: 3, enabled: false }, // SMS
            { id: 32, notification_type_id: 8, channel_id: 4, enabled: true }, // Sockets
            // --- 9. REQUISITION_APPROVED_BY_MANAGER_TO_RH (Aprobación de requisición por parte del manager a Recursos Humanos) ---
            { id: 33, notification_type_id: 9, channel_id: 1, enabled: false }, // Email
            { id: 34, notification_type_id: 9, channel_id: 2, enabled: false }, // WhatsApp
            { id: 35, notification_type_id: 9, channel_id: 3, enabled: false }, // SMS
            { id: 36, notification_type_id: 9, channel_id: 4, enabled: true }, // Sockets
            // --- 10. REQUISITION_APPROVED_BY_RH (Aprobación de requisición por parte de Recursos Humanos) ---
            { id: 37, notification_type_id: 10, channel_id: 1, enabled: true }, // Email
            { id: 38, notification_type_id: 10, channel_id: 2, enabled: false }, // WhatsApp
            { id: 39, notification_type_id: 10, channel_id: 3, enabled: false }, // SMS
            { id: 40, notification_type_id: 10, channel_id: 4, enabled: true }, // Sockets
            // --- 11. INTERVIEW_SCHEDULED_INTERVIEWER (Programación de entrevista al entrevistador) ---
            { id: 41, notification_type_id: 11, channel_id: 1, enabled: true }, // Email
            { id: 42, notification_type_id: 11, channel_id: 2, enabled: false }, // WhatsApp (true)
            { id: 43, notification_type_id: 11, channel_id: 3, enabled: false }, // SMS
            { id: 44, notification_type_id: 11, channel_id: 4, enabled: true }, // Sockets
            // --- 12. INTERVIEW_RESCHEDULED (Reprogramación de entrevista) ---
            { id: 45, notification_type_id: 12, channel_id: 1, enabled: true }, // Email
            { id: 46, notification_type_id: 12, channel_id: 2, enabled: false }, // WhatsApp (true)
            { id: 47, notification_type_id: 12, channel_id: 3, enabled: false }, // SMS
            { id: 48, notification_type_id: 12, channel_id: 4, enabled: false }, // Sockets
            // --- 13. INTERVIEW_RESCHEDULED_INTERVIEWER (Reprogramación de entrevista al entrevistador) ---
            { id: 49, notification_type_id: 13, channel_id: 1, enabled: true }, // Email
            { id: 50, notification_type_id: 13, channel_id: 2, enabled: false }, // WhatsApp (true)
            { id: 51, notification_type_id: 13, channel_id: 3, enabled: false }, // SMS
            { id: 52, notification_type_id: 13, channel_id: 4, enabled: true }, // Sockets
            // --- 14. DOCUMENT_REJECTED (Rechazo de documentación) ---
            { id: 53, notification_type_id: 14, channel_id: 1, enabled: true }, // Email
            { id: 54, notification_type_id: 14, channel_id: 2, enabled: false }, // WhatsApp (true)
            { id: 55, notification_type_id: 14, channel_id: 3, enabled: false }, // SMS
            { id: 56, notification_type_id: 14, channel_id: 4, enabled: false }, // Sockets
            // --- 15. CONTRACT_SIGN (Firma de contrato) ---
            { id: 57, notification_type_id: 15, channel_id: 1, enabled: true }, // Email
            { id: 58, notification_type_id: 15, channel_id: 2, enabled: true }, // WhatsApp
            { id: 59, notification_type_id: 15, channel_id: 3, enabled: false }, // SMS
            { id: 60, notification_type_id: 15, channel_id: 4, enabled: false }, // Sockets
            // --- 16. CONTRACT_SIGN_TOKEN (Firma de contrato con token) ---
            { id: 61, notification_type_id: 16, channel_id: 1, enabled: false }, // Email
            { id: 62, notification_type_id: 16, channel_id: 2, enabled: true }, // WhatsApp
            { id: 63, notification_type_id: 16, channel_id: 3, enabled: false }, // SMS
            { id: 64, notification_type_id: 16, channel_id: 4, enabled: false }, // Sockets
            // --- 17. STAFF_REDUCTION_DOCUMENT_SIGN (Firma de documento de baja con token) ---
            { id: 65, notification_type_id: 17, channel_id: 1, enabled: true }, // Email
            { id: 66, notification_type_id: 17, channel_id: 2, enabled: true }, // WhatsApp
            { id: 67, notification_type_id: 17, channel_id: 3, enabled: false }, // SMS
            { id: 68, notification_type_id: 17, channel_id: 4, enabled: false }, // Sockets
            // --- 18. RECRUITMENT_DOCUMENT_SIGN (Firma de carta oferta con token) ---
            { id: 69, notification_type_id: 18, channel_id: 1, enabled: true }, // Email
            { id: 70, notification_type_id: 18, channel_id: 2, enabled: false }, // WhatsApp
            { id: 71, notification_type_id: 18, channel_id: 3, enabled: false }, // SMS
            { id: 72, notification_type_id: 18, channel_id: 4, enabled: false }, // Sockets
            // --- 19. RECRUITMENT_DOCUMENT_READ (Lectura de carta oferta ) ---
            { id: 73, notification_type_id: 19, channel_id: 1, enabled: true }, // Email
            { id: 74, notification_type_id: 19, channel_id: 2, enabled: false }, // WhatsApp
            { id: 75, notification_type_id: 19, channel_id: 3, enabled: false }, // SMS
            { id: 76, notification_type_id: 19, channel_id: 4, enabled: false }, // Sockets
            // --- 20. USER_CREATED (Credenciales de acceso ) ---
            { id: 77, notification_type_id: 20, channel_id: 1, enabled: true }, // Email
            { id: 78, notification_type_id: 20, channel_id: 2, enabled: false }, // WhatsApp
            { id: 79, notification_type_id: 20, channel_id: 3, enabled: false }, // SMS
            { id: 80, notification_type_id: 20, channel_id: 4, enabled: false }, // Sockets
            // --- 21. DOCUMENT_EXPIRING (Documentos proximos a vencer ) ---
            { id: 81, notification_type_id: 21, channel_id: 1, enabled: true }, // Email
            { id: 82, notification_type_id: 21, channel_id: 2, enabled: false }, // WhatsApp
            { id: 83, notification_type_id: 21, channel_id: 3, enabled: false }, // SMS
            { id: 84, notification_type_id: 21, channel_id: 4, enabled: false }, // Sockets
        ];

        for (const tc of typeChannels) {
            await this.prisma.$queryRaw`
                INSERT INTO NotificacionTipoCanales (id, notification_type_id, channel_id, enabled)
                VALUES (${tc.id}, ${tc.notification_type_id}, ${tc.channel_id}, ${tc.enabled})
                ON DUPLICATE KEY UPDATE enabled = VALUES(enabled);
            `;
        }
    }

    // Seeds initial documents status into the database.
    private async seedDocumentsStatus() {
        const documentsStatus = [
            { idEstatusDocumento: 1, Descripcion: 'SIN ENTREGAR', Activo: true },
            { idEstatusDocumento: 2, Descripcion: 'ENTREGADO', Activo: true },
            { idEstatusDocumento: 3, Descripcion: 'EN REVISION', Activo: true },
            { idEstatusDocumento: 4, Descripcion: 'APROBADO', Activo: true },
            { idEstatusDocumento: 5, Descripcion: 'RECHAZADO', Activo: true },
        ]

        for (const documentStatus of documentsStatus) {
            await this.prisma.$queryRaw`
                INSERT INTO CatEstatusDocumentos (idEstatusDocumento, Descripcion, Activo)
                VALUES (${documentStatus.idEstatusDocumento}, ${documentStatus.Descripcion}, ${documentStatus.Activo})
                ON DUPLICATE KEY UPDATE Descripcion = VALUES(Descripcion), Activo = VALUES(Activo);
            `;
        }
    }

    // Seeds initial interview status into the database.
    private async seedInterviewStatus() {
        const interviewsStatus = [
            { idEstatusEntrevista: 1, descripcion: 'PROGRAMADA', activo: true },
            { idEstatusEntrevista: 2, descripcion: 'TERMINADA', activo: true },
            { idEstatusEntrevista: 3, descripcion: 'CANCELADA', activo: true },
        ]

        for (const interviewStatus of interviewsStatus) {
            await this.prisma.$queryRaw`
                INSERT INTO CatEstatusEntrevista (idEstatusEntrevista, descripcion, activo)
                VALUES (${interviewStatus.idEstatusEntrevista}, ${interviewStatus.descripcion}, ${interviewStatus.activo})
                ON DUPLICATE KEY UPDATE descripcion = VALUES(descripcion), activo = VALUES(activo);
            `;
        }
    }

    // Seeds initial record status into the database.
    private async seedRecordStatus() {
        const recordsStatus = [
            { idEstatus: 1, Descripcion: 'CREACION DE CREDENCIALES', Activo: true },
            { idEstatus: 2, Descripcion: 'CARGA DE DOCUMENTOS', Activo: true },
            { idEstatus: 3, Descripcion: 'VALIDACION DE RECLUTAMIENTO', Activo: true },
            { idEstatus: 4, Descripcion: 'EXPEDIENTE COMPLETO', Activo: true },
            { idEstatus: 5, Descripcion: 'RECHAZO', Activo: true },
        ]

        for (const recordStatus of recordsStatus) {
            await this.prisma.$queryRaw`
                INSERT INTO CatEstatusExpedientes (idEstatus, Descripcion, Activo)
                VALUES (${recordStatus.idEstatus}, ${recordStatus.Descripcion}, ${recordStatus.Activo})
                ON DUPLICATE KEY UPDATE Descripcion = VALUES(Descripcion), Activo = VALUES(Activo);
            `;
        }
    }

    // Seeds initial vacants status into the database.
    private async seedVacantStatus() {
        const vacantsStatus = [
            { idEstatusvacante: 1, decripcion: 'PENDIENTE MANAGER', activo: true },
            { idEstatusvacante: 2, decripcion: 'APROBADO MANAGER', activo: true },
            { idEstatusvacante: 3, decripcion: 'RECHAZADO MANAGER', activo: true },
            { idEstatusvacante: 4, decripcion: 'PENDIENTE RH', activo: true },
            { idEstatusvacante: 5, decripcion: 'APROBADO RH', activo: true },
            { idEstatusvacante: 6, decripcion: 'RECHAZADO RH', activo: true },
            { idEstatusvacante: 7, decripcion: 'CERRADA', activo: true },
            { idEstatusvacante: 8, decripcion: 'CANCELADA', activo: true },
        ];

        for (const vacantStatus of vacantsStatus) {
            await this.prisma.$queryRaw`
            INSERT INTO CatEstatusVacante (idEstatusvacante, decripcion, activo)
            VALUES (${vacantStatus.idEstatusvacante}, ${vacantStatus.decripcion}, ${vacantStatus.activo})
            ON DUPLICATE KEY UPDATE 
                decripcion = ${vacantStatus.decripcion}, 
                activo = ${vacantStatus.activo};
        `;
        }
    }

    // Seeds initial postulation status into the database.
    private async seedPostulationStatus() {
        const postulationsStatus = [
            { idEstatusPostulacion: 1, descripcion: 'POSTULADO', activo: true },
            { idEstatusPostulacion: 2, descripcion: 'EN ENTREVISTAS', activo: true },
            { idEstatusPostulacion: 3, descripcion: 'EN NEGOCIACION', activo: true },
            { idEstatusPostulacion: 4, descripcion: 'DECLINO LA OFERTA', activo: true },
            { idEstatusPostulacion: 5, descripcion: 'RECHAZADO', activo: true },
            { idEstatusPostulacion: 6, descripcion: 'RECLUTADO', activo: true },
        ]

        for (const postulationStatus of postulationsStatus) {
            await this.prisma.$queryRaw`
                INSERT INTO CatEstatusPostulacion (idEstatusPostulacion, descripcion, activo)
                VALUES (${postulationStatus.idEstatusPostulacion}, ${postulationStatus.descripcion}, ${postulationStatus.activo})
                ON DUPLICATE KEY UPDATE descripcion = VALUES(descripcion), activo = VALUES(activo);
            `;
        }
    }

    // Seeds initial gender into the database.
    private async seedGender() {
        const genders = [
            { idGenero: 1, Descripcion: 'MASCULINO', Activo: true },
            { idGenero: 2, Descripcion: 'FEMENINO', Activo: true },
            { idGenero: 3, Descripcion: 'NO BINARIO', Activo: true },
            { idGenero: 4, Descripcion: 'GENERO FLUIDO', Activo: true },
            { idGenero: 5, Descripcion: 'TRANSGENERO MASCULINO', Activo: true },
            { idGenero: 6, Descripcion: 'TRANSGENERO FEMENINO', Activo: true },
            { idGenero: 7, Descripcion: 'OTRO', Activo: true },
            { idGenero: 8, Descripcion: 'PREFIERO NO ESPECIFICAR', Activo: true },
        ]

        for (const gender of genders) {
            await this.prisma.$queryRaw`
                INSERT INTO CatGenero (idGenero, Descripcion, Activo)
                VALUES (${gender.idGenero}, ${gender.Descripcion}, ${gender.Activo})
                ON DUPLICATE KEY UPDATE Descripcion = VALUES(Descripcion), Activo = VALUES(Activo);
            `;
        }
    }

    // Seeds initial languages into the database.
    private async seedLanguages() {
        const languages = [
            { idIdioma: 1, Descripcion: 'ESPAÑOL', Activo: true },
            { idIdioma: 2, Descripcion: 'INGLES', Activo: true },
            { idIdioma: 3, Descripcion: 'FRANCES', Activo: true },
            { idIdioma: 4, Descripcion: 'ALEMAN', Activo: true },
            { idIdioma: 5, Descripcion: 'JAPONES', Activo: true },
        ]

        for (const language of languages) {
            await this.prisma.$queryRaw`
                INSERT INTO CatIdiomas (idIdioma, Descripcion, Activo)
                VALUES (${language.idIdioma}, ${language.Descripcion}, ${language.Activo})
                ON DUPLICATE KEY UPDATE Descripcion = VALUES(Descripcion), Activo = VALUES(Activo);
            `;
        }
    }

    // Seeds initial modalities into the database.
    private async seedModalities() {
        const modalities = [
            { idModalidad: 1, Descripcion: 'PRESENCIAL', Activo: true },
            { idModalidad: 2, Descripcion: 'REMOTO', Activo: true },
            { idModalidad: 3, Descripcion: 'HIBRIDO', Activo: true },
        ]

        for (const modality of modalities) {
            await this.prisma.$queryRaw`
                INSERT INTO CatModalidad (idModalidad, Descripcion, Activo)
                VALUES (${modality.idModalidad}, ${modality.Descripcion}, ${modality.Activo})
                ON DUPLICATE KEY UPDATE Descripcion = VALUES(Descripcion), Activo = VALUES(Activo);
            `;
        }
    }

    // Seeds initial levels into the database.
    private async seedLevels() {
        const levels = [
            { idNivel: 1, Descripcion: 'ALTO', Activo: true },
            { idNivel: 2, Descripcion: 'MEDIO', Activo: true },
            { idNivel: 3, Descripcion: 'BAJO', Activo: true },
        ]

        for (const level of levels) {
            await this.prisma.$queryRaw`
                INSERT INTO CatNivel (idNivel, Descripcion, Activo)
                VALUES (${level.idNivel}, ${level.Descripcion}, ${level.Activo})
                ON DUPLICATE KEY UPDATE Descripcion = VALUES(Descripcion), Activo = VALUES(Activo);
            `;
        }
    }

    // Seeds initial hiring types into the database.
    private async seedHiringTypes() {
        const hiringTypes = [
            { idTipoContratacion: 1, Descripcion: 'TIEMPO COMPLETO (INDETERMINADO)', Activo: 1 },
            { idTipoContratacion: 2, Descripcion: 'MEDIO TIEMPO (INDETERMINADO)', Activo: 1 },
            { idTipoContratacion: 3, Descripcion: 'TEMPORAL / DETERMINADO', Activo: 1 },
            { idTipoContratacion: 4, Descripcion: 'POR PROYECTO', Activo: 1 },
            { idTipoContratacion: 5, Descripcion: 'HONORARIOS / FREELANCE / CONTRACTOR', Activo: 1 },
            { idTipoContratacion: 6, Descripcion: 'PRÁCTICAS / BECARIO / PASANTÍA', Activo: 1 },
        ];

        for (const hiringType of hiringTypes) {
            await this.prisma.$queryRaw`
            INSERT INTO CatTipoContratacion (idTipoContratacion, Descripcion, Activo)
            VALUES (
                ${hiringType.idTipoContratacion}, 
                ${hiringType.Descripcion}, 
                ${hiringType.Activo}
            )
            ON DUPLICATE KEY UPDATE 
                Descripcion = VALUES(Descripcion), 
                Activo = VALUES(Activo);
        `;
        }
    }

    // Seeds initial course types into the database.
    private async seedCourseTypes() {
        const courseTypes = [
            { idTipoCurso: 1, Descripcion: 'CAPACITACIÓN DE INDUCCIÓN Y ONBOARDING', activo: true },
            { idTipoCurso: 2, Descripcion: 'CAPACITACIÓN ESPECÍFICA (HARD / SOFT SKILLS)', activo: true },
            { idTipoCurso: 3, Descripcion: 'PLAN DE CARRERA Y LIDERAZGO (UPSKILLING)', activo: true },
            { idTipoCurso: 4, Descripcion: 'CAPACITACIÓN NORMATIVA Y DE CUMPLIMIENTO REGULATORIO (COMPLIANCE)', activo: true },
        ];

        for (const courseType of courseTypes) {
            await this.prisma.$queryRaw`
                INSERT INTO CatTipoCurso (idTipoCurso, Descripcion, activo)
                VALUES (${courseType.idTipoCurso}, ${courseType.Descripcion}, ${courseType.activo})
                ON DUPLICATE KEY UPDATE Descripcion = VALUES(Descripcion), activo = VALUES(activo);
            `;
        }
    }

    // Seeds initial position types into the database.
    private async seedPositionTypes() {
        const tiposPuesto = [
            { id: 1, descripcion: 'DIRECTIVO / C-LEVEL', activo: 1 },
            { id: 2, descripcion: 'GERENCIAL', activo: 1 },
            { id: 3, descripcion: 'JEFATURA / SUPERVISOR', activo: 1 },
            { id: 4, descripcion: 'PROFESIONAL / ESPECIALISTA', activo: 1 },
            { id: 5, descripcion: 'ANALISTA / ADMINISTRATIVO', activo: 1 },
            { id: 6, descripcion: 'TÉCNICO', activo: 1 },
            { id: 7, descripcion: 'OPERATIVO', activo: 1 },
            { id: 8, descripcion: 'PASANTE / BECARIO', activo: 1 },
            { id: 9, descripcion: 'OTRO', activo: 1 },
        ];

        for (const tipo of tiposPuesto) {
            await this.prisma.$queryRaw`
            INSERT INTO CatTipoPuesto (idTipoPuesto, Descripcion, Activo)
            VALUES (${tipo.id}, ${tipo.descripcion}, ${tipo.activo})
            ON DUPLICATE KEY UPDATE 
                Descripcion = VALUES(Descripcion),
                Activo = VALUES(Activo);
        `;
        }
    }

    // Seeds initial publication types into the database.
    private async seedPublicationTypes() {
        const publicationTypes = [
            { id: 1, descripcion: 'INTERNA', activo: 1 },
            { id: 2, descripcion: 'EXTERNA', activo: 1 },
            { id: 3, descripcion: 'MIXTA', activo: 1 },
        ];

        for (const tipo of publicationTypes) {
            await this.prisma.$queryRaw`
            INSERT INTO CatTiposPublicacion (idTipoPublicacion, descripcion, activo)
            VALUES (${tipo.id}, ${tipo.descripcion}, ${tipo.activo})
            ON DUPLICATE KEY UPDATE
                descripcion = VALUES(descripcion),
                activo = VALUES(activo);
        `;
        }
    }

    // Seeds initial education levels into the database.
    private async seedEducationLevels() {
        const nivelesEstudio = [
            { id: 1, descripcion: 'EDUCACIÓN BÁSICA (PRIMARIA / SECUNDARIA)', activo: 1 },
            { id: 2, descripcion: 'BACHILLERATO / PREPARATORIA TRUNCA', activo: 1 },
            { id: 3, descripcion: 'BACHILLERATO / PREPARATORIA CONCLUIDA', activo: 1 },
            { id: 4, descripcion: 'CARRERA TÉCNICA / TÉCNICO SUPERIOR', activo: 1 },
            { id: 5, descripcion: 'NIVEL SUPERIOR EN CURSO', activo: 1 },
            { id: 6, descripcion: 'NIVEL SUPERIOR TRUNCA', activo: 1 },
            { id: 7, descripcion: 'NIVEL SUPERIOR CONCLUIDO', activo: 1 },
            { id: 8, descripcion: 'ESPECIALIDAD / DIPLOMADO', activo: 1 },
            { id: 9, descripcion: 'MAESTRÍA', activo: 1 },
            { id: 10, descripcion: 'DOCTORADO', activo: 1 },
        ];

        for (const nivel of nivelesEstudio) {
            await this.prisma.$queryRaw`
            INSERT INTO CatEscolaridad (idNivelEstudios, Descripcion, Activo)
            VALUES (${nivel.id}, ${nivel.descripcion}, ${nivel.activo})
            ON DUPLICATE KEY UPDATE 
                Descripcion = VALUES(Descripcion),
                Activo = VALUES(Activo);
        `;
        }
    }

    // Seeds initial marital status into the database.
    private async seedMaritalStatus() {
        const estadosCiviles = [
            { id: 1, descripcion: 'SOLTERO(A)', activo: 1 },
            { id: 2, descripcion: 'CASADO(A)', activo: 1 },
            { id: 3, descripcion: 'UNIÓN LIBRE', activo: 1 },
            { id: 4, descripcion: 'DIVORCIADO(A)', activo: 1 },
            { id: 5, descripcion: 'VIUDO(A)', activo: 1 },
            { id: 6, descripcion: 'SEPARADO(A)', activo: 1 },
        ];

        for (const estadoCivil of estadosCiviles) {
            await this.prisma.$queryRaw`
            INSERT INTO CatEstadoCivil (idEstadoCivil, Descripcion, Activo)
            VALUES (${estadoCivil.id}, ${estadoCivil.descripcion}, ${estadoCivil.activo})
            ON DUPLICATE KEY UPDATE 
                Descripcion = VALUES(Descripcion),
                Activo = VALUES(Activo);
        `;
        }
    }

    // Seeds initial salary levels into the database.
    // private async seedSalaryLevels() {
    //     const nivelesSalario = [
    //         { id: 1, nombre: 'Nivel 1', descripcion: 'Estructura Operativa / Entry Level (Junior & Semi-Senior)', activo: 1, idEmpresa: 1, minimo: 10000.00, maximo: 25000.00 },
    //         { id: 2, nombre: 'Nivel 2', descripcion: 'Estructura Profesional Avanzada (Seniors & Especialistas)', activo: 1, idEmpresa: 1, minimo: 25000.00, maximo: 45000.00 },
    //         { id: 3, nombre: 'Nivel 3', descripcion: 'Liderazgo Táctico / Mandos Medios Iniciales (Team Leaders & Coordinadores)', activo: 1, idEmpresa: 1, minimo: 45000.00, maximo: 70000.00 },
    //         { id: 4, nombre: 'Nivel 4', descripcion: 'Estructura Estratégica / Mandos Medios Altos (Gerentes & Heads Of)', activo: 1, idEmpresa: 1, minimo: 70000.00, maximo: 95000.00 },
    //         { id: 5, nombre: 'Nivel 5', descripcion: 'Estructura Ejecutiva / Alta Dirección (Directores, VP & C-Level)', activo: 1, idEmpresa: 1, minimo: 95000.00, maximo: 150000.00 }
    //     ];

    //     for (const nivel of nivelesSalario) {
    //         await this.prisma.$queryRaw`
    //             INSERT INTO CatNivelesSalario (IdNivelSalario, NombreNivel, Descripcion, Activo, IdEmpresa, SalarioMinimo, SalarioMaximo)
    //             VALUES (${nivel.id}, ${nivel.nombre}, ${nivel.descripcion}, ${nivel.activo}, ${nivel.idEmpresa}, ${nivel.minimo}, ${nivel.maximo})
    //             ON DUPLICATE KEY UPDATE 
    //                 NombreNivel = VALUES(NombreNivel),
    //                 Descripcion = VALUES(Descripcion),
    //                 Activo = VALUES(Activo),
    //                 IdEmpresa = VALUES(IdEmpresa),
    //                 SalarioMinimo = VALUES(SalarioMinimo),
    //                 SalarioMaximo = VALUES(SalarioMaximo);
    //         `;
    //     }
    // }

    // Seeds initial location types into the database.
    private async seedTiposUbicacion() {
        const types = [
            { id: 1, codigo: 'CORP', descripcion: 'Corporativo / Oficina Principal', activo: true },
            { id: 2, codigo: 'SUCR', descripcion: 'Sucursal estándar', activo: true },
            { id: 3, codigo: 'PLANTA', descripcion: 'Planta de Producción / Fábrica', activo: true },
            { id: 4, codigo: 'TIENDA', descripcion: 'Tienda / Punto de Venta', activo: true },
            { id: 5, codigo: 'CEDI', descripcion: 'Centro de Distribución / Almacén', activo: true },
        ];

        for (const type of types) {
            await this.prisma.$queryRaw`
            INSERT INTO CatTiposUbicacion (idTipoUbicacion, Codigo, Descripcion, Activo)
            VALUES (${type.id}, ${type.codigo}, ${type.descripcion}, ${type.activo})
            ON DUPLICATE KEY UPDATE 
                Codigo = VALUES(Codigo),
                Descripcion = VALUES(Descripcion), 
                Activo = VALUES(Activo);
        `;
        }
    }

    // Seeds initial request position status into the database.
    private async seedEstatusSolicitudPuesto() {
        const types = [
            { id: 1, descripcion: 'PENDIENTE', activo: 1 },
            { id: 2, descripcion: 'RECHAZADO', activo: 1 },
            { id: 3, descripcion: 'APROBADO', activo: 1 },
        ];

        for (const type of types) {
            await this.prisma.$queryRaw`
            INSERT INTO CatEstatusSolicitudPuesto (id, descripcion, activo)
            VALUES (${type.id}, ${type.descripcion}, ${type.activo})
            ON DUPLICATE KEY UPDATE 
                descripcion = VALUES(descripcion), 
                activo = VALUES(activo);
        `;
        }
    }

    // Seeds initial contract status into the database.
    private async seedEstatusContratos() {
        const types = [
            { idEstatusContrato: 1, descripcion: 'PENDIENTE DE GENERAR', activo: 1 },
            { idEstatusContrato: 2, descripcion: 'ENVIADO A FIRMA', activo: 1 },
            { idEstatusContrato: 3, descripcion: 'FIRMADO POR EMPLEADO', activo: 1 },
            { idEstatusContrato: 4, descripcion: 'FINALIZADO (NOM-151)', activo: 1 },
            { idEstatusContrato: 5, descripcion: 'CANCELADO', activo: 1 },
        ];

        for (const type of types) {
            await this.prisma.$queryRaw`
            INSERT INTO CatEstatusContratos (idEstatusContrato, descripcion, activo)
            VALUES (${type.idEstatusContrato}, ${type.descripcion}, ${type.activo})
            ON DUPLICATE KEY UPDATE 
                descripcion = VALUES(descripcion), 
                activo = VALUES(activo);
        `;
        }
    }

    // Seeds initial currency types into the database.
    private async seedTiposMoneda() {
        const types = [
            { idTipoMoneda: 1, codigo: 'MXN', descripcion: 'Peso Mexicano' },
            { idTipoMoneda: 2, codigo: 'USD', descripcion: 'Dólar Americano' },
            { idTipoMoneda: 3, codigo: 'EUR', descripcion: 'Euro' },
        ];

        for (const type of types) {
            await this.prisma.$queryRaw`
            INSERT INTO CatTiposMoneda (idTipoMoneda, codigo, descripcion)
            VALUES (${type.idTipoMoneda}, ${type.codigo}, ${type.descripcion})
            ON DUPLICATE KEY UPDATE 
                descripcion = VALUES(descripcion), 
                activo = VALUES(activo);
        `;
        }
    }

    // Seeds initial payment frequencies into the database.
    private async seedPeriodicidadesPago() {
        const types = [
            { idPeriodicidadPago: 1, descripcion: 'Semanal' },
            { idPeriodicidadPago: 2, descripcion: 'Catorcenal' },
            { idPeriodicidadPago: 3, descripcion: 'Quincenal' },
            { idPeriodicidadPago: 4, descripcion: 'Mensual' },
        ];

        for (const type of types) {
            await this.prisma.$queryRaw`
            INSERT INTO CatPeriodicidadesPago (idPeriodicidadPago, descripcion)
            VALUES (${type.idPeriodicidadPago}, ${type.descripcion})
            ON DUPLICATE KEY UPDATE 
                descripcion = VALUES(descripcion);
        `;
        }
    }

    // Seeds initial payment frequencies into the database.
    private async seedPlantillasNotificaciones() {
        const types = [
            { template_id: 1, template_name: 'link_firmar_contrato', type: 'whatsapp', content: `¡Hola {{1}}! 👋\n\nNos da mucho gusto darte la bienvenida a *{{2}}*.\n\nTu contrato laboral ya se encuentra generado y listo para firmar. Por favor, ingresa al siguiente enlace para revisar y firmar tu documento:\n\n🔗 {{3}}\n\nSi tienes alguna duda durante el proceso, comunícate con el equipo de Talent Core.`, status: 'ACTIVE', gupshupId: '75d01c5d-7fe9-4709-b838-12bcab8ad68e', noParams: 3 }, // Variables: {{1}} = Nombre, {{2}} = Nombre de la Empresa / Proceso, {{3}} = Link de firma
            { template_id: 2, template_name: 'token_firma_contrato_2', type: 'whatsapp', content: `Tu código de verificación es {{1}}. Por tu seguridad, no lo compartas.`, status: 'ACTIVE', gupshupId: 'ce2b090f-ad9b-4a0b-9cc5-ae70acf99f30', noParams: 1 }, // Variables: {{1}} = Token / Código OTP
        ];

        for (const type of types) {
            await this.prisma.$queryRaw`
            INSERT INTO PlantillasNotificaciones (template_id, template_name, type, content, status, gupshupId, noParams )
            VALUES (${type.template_id}, ${type.template_name}, ${type.type}, ${type.content}, ${type.status}, ${type.gupshupId}, ${type.noParams})
            ON DUPLICATE KEY UPDATE 
                template_name = VALUES(template_name),
                type = VALUES(type),
                content = VALUES(content),
                status = VALUES(status),
                gupshupId = VALUES(gupshupId),
                noParams = VALUES(noParams);
        `;
        }
    }

    // Seeds initial workflow modules into CatModuloFlujo
    private async seedModulosFlujo() {
        const modulos = [
            { idModuloFlujo: 1, codigo: 'INCIDENCIAS', nombre: 'Módulo de Incidencias y Permisos' },
            { idModuloFlujo: 2, codigo: 'MOVIMIENTOS', nombre: 'Módulo de Movimientos Internos de Personal' },
        ];

        for (const modulo of modulos) {
            await this.prisma.$queryRaw`
                INSERT INTO CatModuloFlujo (idModuloFlujo, codigo, nombre)
                VALUES (${modulo.idModuloFlujo}, ${modulo.codigo}, ${modulo.nombre})
                ON DUPLICATE KEY UPDATE 
                    codigo = VALUES(codigo),
                    nombre = VALUES(nombre);
            `;
        }
    }

    // Seeds movement types into CatTipoMovimiento
    private async seedTiposMovimiento() {
        const tipos = [
            // idModuloFlujo = 1 (Incidencias y Permisos)
            { idTipoMovimiento: 1, idModuloFlujo: 1, codigo: 'VACACIONES', nombre: 'Solicitud de Vacaciones', activo: 1 },
            { idTipoMovimiento: 2, idModuloFlujo: 1, codigo: 'PERMISO_CON_GOCE', nombre: 'Permiso con Goce de Sueldo', activo: 1 },
            { idTipoMovimiento: 3, idModuloFlujo: 1, codigo: 'PERMISO_SIN_GOCE', nombre: 'Permiso sin Goce de Sueldo', activo: 1 },
            { idTipoMovimiento: 4, idModuloFlujo: 1, codigo: 'INCAPACIDAD_MEDICA', nombre: 'Incapacidad Médica (IMSS/Certificado)', activo: 1 },
            { idTipoMovimiento: 5, idModuloFlujo: 1, codigo: 'PERMUTA_TURNO', nombre: 'Permuta o Cambio de Turno', activo: 1 },
            { idTipoMovimiento: 6, idModuloFlujo: 1, codigo: 'DIAS_ECONOMICOS', nombre: 'Días Económicos / Personales', activo: 1 },
            { idTipoMovimiento: 7, idModuloFlujo: 1, codigo: 'HOMEOFFICE_TEMPORAL', nombre: 'Permiso de Trabajo Remoto (Home Office)', activo: 1 },
            { idTipoMovimiento: 8, idModuloFlujo: 1, codigo: 'HORAS_EXTRAS', nombre: 'Autorización de Tiempo Extra', activo: 1 },

            // idModuloFlujo = 2 (Movimientos de Personal)
            { idTipoMovimiento: 9, idModuloFlujo: 2, codigo: 'PROMOCION', nombre: 'Promoción', activo: 1 },
            { idTipoMovimiento: 10, idModuloFlujo: 2, codigo: 'CAMBIO_AREA', nombre: 'Cambio de Área', activo: 1 },
            { idTipoMovimiento: 11, idModuloFlujo: 2, codigo: 'AJUSTE_SALARIAL', nombre: 'Ajuste Salarial', activo: 1 },
            { idTipoMovimiento: 12, idModuloFlujo: 2, codigo: 'REUBICACION_GEOGRAFICA', nombre: 'Reubicación Geográfica', activo: 1 },
            { idTipoMovimiento: 13, idModuloFlujo: 2, codigo: 'BAJA_PERSONAL', nombre: 'Baja de Personal', activo: 1 },
        ];

        for (const tipo of tipos) {
            await this.prisma.$queryRaw`
                INSERT INTO CatTipoMovimiento (idTipoMovimiento, idModuloFlujo, codigo, nombre, activo)
                VALUES (${tipo.idTipoMovimiento}, ${tipo.idModuloFlujo}, ${tipo.codigo}, ${tipo.nombre}, ${tipo.activo})
                ON DUPLICATE KEY UPDATE 
                    nombre = VALUES(nombre),
                    activo = VALUES(activo);
            `;
        }
    }


    private async seedCamposPlantilla() {
        const campos = [
            // DATOS DEL EMPLEADO
            { clave: 'empleado.nombre', nombre: 'Nombre completo', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Nombre completo del empleado', orden: 1 },
            { clave: 'empleado.nombres', nombre: 'Nombre(s)', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Nombre o nombres del empleado', orden: 2 },
            { clave: 'empleado.apellido_paterno', nombre: 'Apellido paterno', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Apellido paterno del empleado', orden: 3 },
            { clave: 'empleado.apellido_materno', nombre: 'Apellido materno', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Apellido materno del empleado', orden: 4 },
            { clave: 'empleado.curp', nombre: 'CURP', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Clave Única de Registro de Población', orden: 5 },
            { clave: 'empleado.rfc', nombre: 'RFC', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Registro Federal de Contribuyentes', orden: 6 },
            { clave: 'empleado.nss', nombre: 'Número de seguridad social', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Número de Seguridad Social', orden: 7 },
            { clave: 'empleado.fecha_nacimiento', nombre: 'Fecha de nacimiento', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Fecha de nacimiento del empleado', orden: 8 },
            { clave: 'empleado.telefono', nombre: 'Teléfono', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Teléfono de contacto', orden: 9 },
            { clave: 'empleado.correo', nombre: 'Correo electrónico', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Correo electrónico del empleado', orden: 10 },
            { clave: 'empleado.direccion', nombre: 'Domicilio', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Domicilio del empleado', orden: 11 },
            { clave: 'empleado.estado_civil', nombre: 'Estado civil', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Estado civil del empleado', orden: 12 },
            { clave: 'empleado.sexo', nombre: 'Sexo', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Sexo del empleado', orden: 13 },
            { clave: 'empleado.puesto', nombre: 'Puesto', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Puesto que desempeña el empleado', orden: 14 },
            { clave: 'empleado.area', nombre: 'Área', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Área a la que pertenece el empleado', orden: 15 },
            { clave: 'empleado.ubicacion', nombre: 'Ubicación de trabajo', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Ubicación o centro de trabajo asignado al empleado', orden: 16 },
            { clave: 'empleado.fecha_ingreso', nombre: 'Fecha de ingreso', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Fecha de ingreso a la empresa', orden: 17 },
            { clave: 'empleado.salarioBruto', nombre: 'Salario Bruto', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Salario bruto registrado para el empleado', orden: 18 },
            { clave: 'empleado.salarioNeto', nombre: 'Salario Neto', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Salario neto registrado para el empleado', orden: 19 },
            { clave: 'empleado.cuenta_bancaria', nombre: 'Cuenta bancaria', grupo: 'Datos del empleado', entidad: 'empleado', descripcion: 'Cuenta bancaria del empleado, si está disponible y autorizado', orden: 20 },
            // DATOS DEL CANDIDATO
            { clave: 'candidato.nombre', nombre: 'Nombre completo', grupo: 'Datos del candidato', entidad: 'candidato', descripcion: 'Nombre completo del candidato', orden: 1 },
            { clave: 'candidato.nombres', nombre: 'Nombre(s)', grupo: 'Datos del candidato', entidad: 'candidato', descripcion: 'Nombre o nombres del candidato', orden: 2 },
            { clave: 'candidato.apellido_paterno', nombre: 'Apellido paterno', grupo: 'Datos del candidato', entidad: 'candidato', descripcion: 'Apellido paterno del candidato', orden: 3 },
            { clave: 'candidato.apellido_materno', nombre: 'Apellido materno', grupo: 'Datos del candidato', entidad: 'candidato', descripcion: 'Apellido materno del candidato', orden: 4 },
            { clave: 'candidato.correo', nombre: 'Correo electrónico', grupo: 'Datos del candidato', entidad: 'candidato', descripcion: 'Correo electrónico de contacto del candidato', orden: 5 },
            { clave: 'candidato.telefono', nombre: 'Teléfono', grupo: 'Datos del candidato', entidad: 'candidato', descripcion: 'Teléfono de contacto del candidato', orden: 6 },
            { clave: 'candidato.curp', nombre: 'CURP', grupo: 'Datos del candidato', entidad: 'candidato', descripcion: 'Clave Única de Registro de Población del candidato', orden: 7 },
            { clave: 'candidato.puesto', nombre: 'Puesto al que se postula', grupo: 'Datos del candidato', entidad: 'candidato', descripcion: 'Puesto al que está postulándose el candidato', orden: 8 },
            { clave: 'candidato.area', nombre: 'Área de contratación', grupo: 'Datos del candidato', entidad: 'candidato', descripcion: 'Área a la que pertenecerá el candidato si es contratado', orden: 9 },
            { clave: 'candidato.ubicacion', nombre: 'Ubicación de trabajo', grupo: 'Datos del candidato', entidad: 'candidato', descripcion: 'Ubicación o centro de trabajo al que será asignado el candidato', orden: 10 },
            // DATOS DE LA EMPRESA
            { clave: 'empresa.nombre', nombre: 'Nombre comercial', grupo: 'Datos de la empresa', entidad: 'empresa', descripcion: 'Nombre comercial de la empresa', orden: 1 },
            { clave: 'empresa.razon_social', nombre: 'Razón social', grupo: 'Datos de la empresa', entidad: 'empresa', descripcion: 'Razón social registrada de la empresa', orden: 2 },
            { clave: 'empresa.rfc', nombre: 'RFC de la empresa', grupo: 'Datos de la empresa', entidad: 'empresa', descripcion: 'RFC de la empresa', orden: 3 },
            { clave: 'empresa.direccion_fiscal', nombre: 'Dirección fiscal', grupo: 'Datos de la empresa', entidad: 'empresa', descripcion: 'Domicilio fiscal de la empresa', orden: 4 },
            { clave: 'empresa.codigo_postal', nombre: 'Código postal', grupo: 'Datos de la empresa', entidad: 'empresa', descripcion: 'Código postal del domicilio fiscal', orden: 5 },
            { clave: 'empresa.telefono', nombre: 'Teléfono de la empresa', grupo: 'Datos de la empresa', entidad: 'empresa', descripcion: 'Teléfono de contacto de la empresa', orden: 6 },
            { clave: 'empresa.correo', nombre: 'Correo de la empresa', grupo: 'Datos de la empresa', entidad: 'empresa', descripcion: 'Correo electrónico de la empresa', orden: 7 },
            // FECHA DE GENERACIÓN
            { clave: 'fecha_generacion.completa', nombre: 'Fecha de generación completa', grupo: 'Fecha de generación', entidad: 'sistema', descripcion: 'Fecha completa de generación del documento', orden: 1 },
            { clave: 'fecha_generacion.dia', nombre: 'Día de generación', grupo: 'Fecha de generación', entidad: 'sistema', descripcion: 'Día de generación del documento', orden: 2 },
            { clave: 'fecha_generacion.mes', nombre: 'Mes de generación', grupo: 'Fecha de generación', entidad: 'sistema', descripcion: 'Mes de generación del documento', orden: 3 },
            { clave: 'fecha_generacion.anio', nombre: 'Año de generación', grupo: 'Fecha de generación', entidad: 'sistema', descripcion: 'Año de generación del documento', orden: 4 },
        ];

        for (const campo of campos) {
            await this.prisma.$executeRaw`
            INSERT INTO CatCamposPlantilla
                (clave, nombre, grupo, entidad, descripcion, orden)
            VALUES (
                ${campo.clave},
                ${campo.nombre},
                ${campo.grupo},
                ${campo.entidad},
                ${campo.descripcion},
                ${campo.orden}
            )
            ON DUPLICATE KEY UPDATE
                nombre = VALUES(nombre),
                grupo = VALUES(grupo),
                entidad = VALUES(entidad),
                descripcion = VALUES(descripcion),
                orden = VALUES(orden);
            `;
        }
    }
}