export interface LatLng {
    latitud: number;
    longitud: number;
}

export interface ReverseGeocodeResult {
    formattedAddress: string;
    placeId?: string;
}

export interface GoogleGeocodingResponse {
    status: string;
    error_message?: string;
    results: Array<{
        place_id?: string;
        formatted_address: string;
        types: string[];
        geometry: {
            location: { lat: number; lng: number };
        };
    }>;
}
