import { CACHE_TTLS, sharedCache } from '../core/cache.js';
import { formatErrorResponse, formatWeatherEnvelope } from '../core/formatter.js';
import { fetchWithGuard } from '../core/http.js';
import type { ProviderConfig, VimiResponse, WeatherDto } from '../types.js';

const WMO_CODES: Record<number, string> = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Depositing rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  71: 'Slight snow',
  73: 'Moderate snow',
  75: 'Heavy snow',
  80: 'Slight rain showers',
  81: 'Moderate rain showers',
  82: 'Violent rain showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with slight hail',
  99: 'Thunderstorm with heavy hail',
};

function extractCityName(raw: string): string {
  const cleaned = raw
    .replace(/\b(current|live|today|tomorrow|weather|temperature|forecast|aqi|air\s*quality|humidity|wind|climate|conditions?|in|at|for|of|the|what|is)\b/gi, ' ')
    .replace(/[?!.,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || raw.trim();
}

interface GeoResult {
  name: string;
  country?: string;
  admin1?: string;
  latitude: number;
  longitude: number;
}

export async function queryWeather(
  rawQuery: string,
  config: ProviderConfig = {}
): Promise<VimiResponse<WeatherDto>> {
  const start = performance.now();
  const timeoutMs = config.timeoutMs ?? 3000;
  const city = extractCityName(rawQuery);
  const cacheKey = `weather:${city.toLowerCase()}`;

  if (!config.bypassCache) {
    const hit = sharedCache.get(cacheKey) as VimiResponse<WeatherDto> | undefined;
    if (hit) {
      return {
        ...hit,
        query: rawQuery,
        cached: true,
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
      };
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('TIMEOUT')), timeoutMs);

  try {
    // Step 1: Resolve coordinates (cached 60 mins)
    const geoCacheKey = `geo:${city.toLowerCase()}`;
    let geo = sharedCache.get(geoCacheKey) as GeoResult | undefined;

    if (!geo) {
      const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
        city
      )}&count=1&language=en&format=json`;
      const geoRes = await fetchWithGuard(geoUrl, { signal: controller.signal, mode: 'api' });
      const geoJson = JSON.parse(geoRes.text) as { results?: GeoResult[] };
      if (!geoJson.results || geoJson.results.length === 0) {
        throw new Error(`CITY_NOT_FOUND: Could not geocode "${city}"`);
      }
      geo = geoJson.results[0];
      sharedCache.set(geoCacheKey, geo, CACHE_TTLS.ENCYCLOPEDIA_ACADEMIC);
    }

    // Step 2: Fetch Open-Meteo Forecast + Air Quality in parallel
    const forecastUrl = `https://api.open-meteo.com/v1/forecast?latitude=${geo.latitude}&longitude=${geo.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=7`;
    const aqiUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${geo.latitude}&longitude=${geo.longitude}&current=us_aqi`;

    const [forecastRes, aqiResult] = await Promise.allSettled([
      fetchWithGuard(forecastUrl, { signal: controller.signal, mode: 'api' }),
      fetchWithGuard(aqiUrl, { signal: controller.signal, mode: 'api' }),
    ]);

    if (forecastRes.status !== 'fulfilled') {
      throw forecastRes.reason;
    }

    const forecastJson = JSON.parse(forecastRes.value.text) as {
      current?: {
        time?: string;
        temperature_2m?: number;
        apparent_temperature?: number;
        relative_humidity_2m?: number;
        wind_speed_10m?: number;
        weather_code?: number;
      };
      daily?: {
        time?: string[];
        weather_code?: number[];
        temperature_2m_max?: number[];
        temperature_2m_min?: number[];
      };
    };

    if (!forecastJson.current || typeof forecastJson.current.temperature_2m !== 'number') {
      throw new Error('Invalid Open-Meteo forecast response');
    }

    let aqiUs: number | undefined;
    if (aqiResult.status === 'fulfilled') {
      try {
        const aqiJson = JSON.parse(aqiResult.value.text) as { current?: { us_aqi?: number } };
        if (typeof aqiJson.current?.us_aqi === 'number') {
          aqiUs = aqiJson.current.us_aqi;
        }
      } catch {
        // Optional AQI
      }
    }

    const dailyForecast: WeatherDto['dailyForecast'] = [];
    const dates = forecastJson.daily?.time ?? [];
    for (let i = 0; i < dates.length; i++) {
      const code = forecastJson.daily?.weather_code?.[i] ?? 0;
      dailyForecast.push({
        date: dates[i],
        tempMaxC: forecastJson.daily?.temperature_2m_max?.[i] ?? 0,
        tempMinC: forecastJson.daily?.temperature_2m_min?.[i] ?? 0,
        condition: WMO_CODES[code] ?? `Code ${code}`,
      });
    }

    const nowUtc = new Date().toISOString();
    const locationLabel = [geo.name, geo.admin1, geo.country].filter(Boolean).join(', ');
    const currentCode = forecastJson.current.weather_code ?? 0;

    const dto: WeatherDto = {
      location: locationLabel,
      latitude: geo.latitude,
      longitude: geo.longitude,
      temperatureC: forecastJson.current.temperature_2m,
      feelsLikeC:
        forecastJson.current.apparent_temperature ?? forecastJson.current.temperature_2m,
      humidityPercent: forecastJson.current.relative_humidity_2m ?? 0,
      windSpeedKmh: forecastJson.current.wind_speed_10m ?? 0,
      condition: WMO_CODES[currentCode] ?? `Code ${currentCode}`,
      aqiUs,
      dailyForecast,
      timestampUtc: nowUtc,
    };

    const response = formatWeatherEnvelope(
      rawQuery,
      dto,
      {
        sourceUrl: forecastUrl,
        timestampUtc: nowUtc,
        provider: 'Open-Meteo APIs',
        tier: 'LIVE_STRUCTURED',
      },
      Math.max(1, Math.round(performance.now() - start)),
      false
    );

    sharedCache.set(cacheKey, response, CACHE_TTLS.WEATHER_FX);
    return response;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return formatErrorResponse(
      'vimi_weather',
      rawQuery,
      msg.startsWith('CITY_NOT_FOUND') ? 'CITY_NOT_FOUND' : 'NETWORK_UNAVAILABLE',
      msg,
      Math.max(1, Math.round(performance.now() - start))
    ) as VimiResponse<WeatherDto>;
  } finally {
    clearTimeout(timer);
  }
}
