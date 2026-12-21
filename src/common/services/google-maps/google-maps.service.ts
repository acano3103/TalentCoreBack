import { Injectable, Logger } from '@nestjs/common';
import { GoogleGeocodingResponse, LatLng, ReverseGeocodeResult } from './types/google-maps.types';

interface ReverseCacheEntry {
    value: ReverseGeocodeResult | null;
    expiresAt: number;
}

@Injectable()
export class GoogleMapsService {
    private readonly logger = new Logger(GoogleMapsService.name);
    private readonly reverseCache = new Map<string, ReverseCacheEntry>();
    private readonly cacheTtlMs = 1000 * 60 * 60 * 24; // 24h

    private getApiKey(): string {
        const apiKey = process.env.GOOGLE_MAPS_API_KEY;
        if (!apiKey) {
            throw new Error('No está configurada GOOGLE_MAPS_API_KEY.');
        }
        return apiKey;
    }

    private buildCoordKey(latitud: number, longitud: number): string {
        return `${Number(latitud).toFixed(5)},${Number(longitud).toFixed(5)}`;
    }

    // Usamos la dirección completa para obtener las coordenadas
    async geocodeAddress(
        calle: string | null,
        numeroExterior: string | null,
        numeroInterior: string | null,
        colonia: string | null,
        codigoPostal: string | null,
        municipio: string | null,
        estado: string | null,
        pais: string | null = 'México',
    ): Promise<LatLng | null> {
        if (!calle?.trim() || !municipio?.trim() || !estado?.trim()) {
            return null;
        }

        const address = [
            calle.trim(),
            numeroExterior?.trim() ? `No. ${numeroExterior.trim()}` : '',
            numeroInterior?.trim() ? `Interior ${numeroInterior.trim()}` : '',
            colonia?.trim(),
            codigoPostal?.trim(),
            municipio.trim(),
            estado.trim(),
            pais?.trim() || 'México',
        ]
            .filter(Boolean)
            .join(', ');

        const params = new URLSearchParams({
            address,
            key: this.getApiKey(),
            region: 'mx',
            language: 'es',
            components: 'country:MX',
        });

        const response = await fetch(
            `https://maps.googleapis.com/maps/api/geocode/json?${params.toString()}`,
            { signal: AbortSignal.timeout(10000) },
        );

        if (!response.ok) {
            throw new Error(`Error HTTP de Google Geocoding: ${response.status}`);
        }

        const data = (await response.json()) as GoogleGeocodingResponse;
        if (data.status === 'ZERO_RESULTS') return null;
        if (data.status !== 'OK' || !data.results.length) {
            throw new Error(
                `Google Geocoding: ${data.status} - ${data.error_message || 'Error desconocido'}`,
            );
        }

        const bestResult =
            data.results.find((r) => r.types.includes('street_address')) ||
            data.results.find((r) => r.types.includes('premise')) ||
            data.results[0];

        return {
            latitud: bestResult.geometry.location.lat,
            longitud: bestResult.geometry.location.lng,
        };
    }

    // Usamos las coordenadas para obtener la dirección completa
    async reverseGeocode(latitud: number, longitud: number): Promise<ReverseGeocodeResult | null> {
        if (!Number.isFinite(latitud) || !Number.isFinite(longitud)) {
            return null;
        }

        const key = this.buildCoordKey(latitud, longitud);
        const cached = this.reverseCache.get(key);
        if (cached) {
            if (cached.expiresAt > Date.now()) {
                return cached.value;
            }
            this.reverseCache.delete(key);
        }

        const params = new URLSearchParams({
            latlng: `${latitud},${longitud}`,
            key: this.getApiKey(),
            language: 'es',
            result_type: 'street_address|premise|route|sublocality',
        });

        const response = await fetch(
            `https://maps.googleapis.com/maps/api/geocode/json?${params.toString()}`,
            { signal: AbortSignal.timeout(10000) },
        );

        if (!response.ok) {
            throw new Error(`Error HTTP de Google Reverse Geocoding: ${response.status}`);
        }

        const data = (await response.json()) as GoogleGeocodingResponse;
        if (data.status === 'ZERO_RESULTS' || !data.results.length) {
            this.reverseCache.set(key, {
                value: null,
                expiresAt: Date.now() + this.cacheTtlMs,
            });
            return null;
        }

        if (data.status !== 'OK') {
            throw new Error(
                `Google Reverse Geocoding: ${data.status} - ${data.error_message || 'Error desconocido'}`,
            );
        }

        const result: ReverseGeocodeResult = {
            formattedAddress: data.results[0].formatted_address,
            placeId: data.results[0].place_id,
        };

        this.reverseCache.set(key, {
            value: result,
            expiresAt: Date.now() + this.cacheTtlMs,
        });

        return result;
    }

    // Usamos las coordenadas para obtener la dirección completa, pero en lote
    async reverseGeocodeBatch(coords: LatLng[]): Promise<Map<string, string>> {
        const resultMap = new Map<string, string>();
        const unique = new Map<string, LatLng>();

        // Eliminar coordenadas duplicadas y validar coordenadas.
        for (const c of coords) {
            if (!Number.isFinite(c.latitud) || !Number.isFinite(c.longitud)) {
                continue;
            }

            const key = this.buildCoordKey(c.latitud, c.longitud);

            if (!unique.has(key)) {
                unique.set(key, c);
            }
        }

        // Ejecutar las consultas en paralelo.
        await Promise.all(
            Array.from(unique.entries()).map(async ([key, coord]) => {
                try {
                    const res = await this.reverseGeocode(
                        coord.latitud,
                        coord.longitud,
                    );

                    if (res?.formattedAddress) {
                        resultMap.set(key, res.formattedAddress);
                    }
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);

                    this.logger.warn(
                        `Reverse geocode falló para ${key}: ${msg}`,
                    );
                }
            }),
        );

        return resultMap;
    }

}
