import {
    Injectable,
    InternalServerErrorException,
    Logger,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import {
    DEFAULT_DIGITAL_FILES_CONFIG,
    DigitalFilesModuleConfig,
} from './interfaces/digital-files-config.interface';
import { UpdateDigitalFilesConfigDto } from './dto/update-digital-files-config.dto';

@Injectable()
export class DigitalFilesConfigService {
    private readonly logger = new Logger(DigitalFilesConfigService.name);
    private readonly moduloCodigo = 'digital-files';

    constructor(private readonly prisma: PrismaService) { }

    private mergeConfig(
        raw?: Partial<DigitalFilesModuleConfig> | null,
    ): DigitalFilesModuleConfig {
        const minMonthsRaw = Number(
            raw?.reentry?.minMonthsSinceTermination ??
            DEFAULT_DIGITAL_FILES_CONFIG.reentry.minMonthsSinceTermination,
        );

        const minMonthsSinceTermination = Number.isFinite(minMonthsRaw)
            ? Math.max(0, Math.min(120, Math.trunc(minMonthsRaw)))
            : DEFAULT_DIGITAL_FILES_CONFIG.reentry.minMonthsSinceTermination;

        return {
            ...DEFAULT_DIGITAL_FILES_CONFIG,
            ...(raw ?? {}),
            reentry: {
                ...DEFAULT_DIGITAL_FILES_CONFIG.reentry,
                ...(raw?.reentry ?? {}),
                enforceRehireCandidate: Boolean(
                    raw?.reentry?.enforceRehireCandidate ??
                    DEFAULT_DIGITAL_FILES_CONFIG.reentry
                        .enforceRehireCandidate,
                ),
                minMonthsSinceTermination,
            },
            onboarding: {
                ...DEFAULT_DIGITAL_FILES_CONFIG.onboarding,
                ...(raw?.onboarding ?? {}),
                sendDocumentUploadEmail: Boolean(
                    raw?.onboarding?.sendDocumentUploadEmail ??
                    DEFAULT_DIGITAL_FILES_CONFIG.onboarding
                        .sendDocumentUploadEmail,
                ),
            },
        };
    }

    async getConfiguracionExpedientesDigitales(
        idTenant: number,
        _companyId?: number,
    ): Promise<DigitalFilesModuleConfig> {
        const registro =
            await this.prisma.tenantConfiguracionesModulos.findUnique({
                where: {
                    idTenant_moduloCodigo: {
                        idTenant,
                        moduloCodigo: this.moduloCodigo,
                    },
                },
            });

        if (!registro || !registro.configuracion) {
            return this.mergeConfig(null);
        }

        const payload = registro.configuracion as Partial<DigitalFilesModuleConfig> & {
            empresas?: Record<string, Partial<DigitalFilesModuleConfig>>;
        };

        // Compatibilidad si antes existía `empresas`, pero priorizando config general del tenant
        const baseConfig =
            payload.reentry || payload.onboarding
                ? payload
                : Object.values(payload.empresas ?? {})[0] ?? null;

        return this.mergeConfig(baseConfig);
    }

    async updateConfiguracionExpedientesDigitales(
        idTenant: number,
        _companyId: number | undefined,
        dto: UpdateDigitalFilesConfigDto,
    ) {
        try {
            const configuracionFinal: DigitalFilesModuleConfig =
                this.mergeConfig(dto);

            const registro =
                await this.prisma.tenantConfiguracionesModulos.upsert({
                    where: {
                        idTenant_moduloCodigo: {
                            idTenant,
                            moduloCodigo: this.moduloCodigo,
                        },
                    },
                    create: {
                        idTenant,
                        moduloCodigo: this.moduloCodigo,
                        configuracion: configuracionFinal as any,
                        activo: true,
                    },
                    update: {
                        configuracion: configuracionFinal as any,
                        activo: true,
                    },
                });

            this.logger.log(
                `Configuración general de expedientes digitales actualizada para tenant ${idTenant}`,
            );

            return {
                message: 'Configuración actualizada exitosamente',
                data: configuracionFinal,
            };
        } catch (error) {
            this.logger.error(
                `Error al guardar configuración de expedientes digitales para tenant ${idTenant}`,
                error?.stack || error,
            );
            throw new InternalServerErrorException(
                'Ocurrió un error al intentar guardar la configuración del módulo.',
            );
        }
    }
}