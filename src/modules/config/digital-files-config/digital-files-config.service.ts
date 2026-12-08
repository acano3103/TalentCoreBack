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

type ConfiguracionPorEmpresa = Record<string, Partial<DigitalFilesModuleConfig>>;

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
        companyId: number,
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
            empresas?: ConfiguracionPorEmpresa;
        };

        const configEmpresa = payload.empresas?.[String(companyId)] ?? payload;
        return this.mergeConfig(configEmpresa);
    }

    async updateConfiguracionExpedientesDigitales(
        idTenant: number,
        companyId: number,
        dto: UpdateDigitalFilesConfigDto,
    ) {
        try {
            const actual =
                await this.prisma.tenantConfiguracionesModulos.findUnique({
                    where: {
                        idTenant_moduloCodigo: {
                            idTenant,
                            moduloCodigo: this.moduloCodigo,
                        },
                    },
                });

            const payloadActual =
                (actual?.configuracion as
                    | (Partial<DigitalFilesModuleConfig> & {
                        empresas?: ConfiguracionPorEmpresa;
                    })
                    | null) ?? {};

            const nuevaConfigEmpresa: DigitalFilesModuleConfig =
                this.mergeConfig(dto);

            const configuracionFinal = {
                empresas: {
                    ...(payloadActual.empresas ?? {}),
                    [String(companyId)]: nuevaConfigEmpresa,
                },
            };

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
                `Configuración de expedientes digitales actualizada para tenant ${idTenant}, empresa ${companyId}`,
            );

            return {
                message: 'Configuración actualizada exitosamente',
                data: nuevaConfigEmpresa,
                raw: registro.configuracion,
            };
        } catch (error) {
            this.logger.error(
                `Error al guardar configuración de expedientes digitales para tenant ${idTenant}, empresa ${companyId}`,
                error?.stack || error,
            );
            throw new InternalServerErrorException(
                'Ocurrió un error al intentar guardar la configuración del módulo.',
            );
        }
    }
}