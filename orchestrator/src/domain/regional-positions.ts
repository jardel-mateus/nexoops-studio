export type RegionalSlot = "A" | "B";

export type RegionalPosition = {
  regionNumber: number;
  slot: RegionalSlot;
  code: string;
  city: string;
  displayName: string;
};

const regionalCities = [
  "FREDERICO WESTPHALEN",
  "TRÊS PASSOS",
  "SANTA ROSA",
  "SANTO ANGELO",
  "IJUÍ",
  "PALMEIRA DAS MISSÕES",
  "CARAZINHO",
  "ERECHIM",
  "PASSO FUNDO",
  "LAGOA VERMELHA",
  "MARAU",
  "BENTO GONÇALVES",
  "CAXIAS DO SUL",
  "GRAMADO",
  "NOVO HAMBURGO",
  "SANTIAGO",
  "URUGUAIANA",
  "BAGÉ",
  "CHUÍ",
  "PELOTAS",
  "SANTA MARIA",
  "CACHOEIRA DO SUL",
  "SANTA CRUZ DO SUL",
  "ENCANTADO",
  "TAQUARI",
  "CAMAQUÃ",
  "SÃO LEOPOLDO",
  "CANOAS",
  "GRAVATAÍ",
  "ALVORADA",
  "VIAMÃO",
  "CAPÃO DA CANOA",
  "PORTO ALEGRE",
] as const;

export const REGIONAL_POSITIONS: readonly RegionalPosition[] = Object.freeze(
  regionalCities.flatMap((city, index) => {
    const regionNumber = index + 1;
    return (["A", "B"] as const).map((slot) => ({
      regionNumber,
      slot,
      code: `${regionNumber}${slot}`,
      city,
      displayName: `${regionNumber}${slot} ${city}`,
    }));
  }),
);

export function compareRegionalPositions(
  left: Pick<RegionalPosition, "regionNumber" | "slot">,
  right: Pick<RegionalPosition, "regionNumber" | "slot">,
): number {
  if (left.regionNumber !== right.regionNumber) return left.regionNumber - right.regionNumber;
  return left.slot.localeCompare(right.slot, "en");
}

export function filterRegionalPositions(
  positions: readonly RegionalPosition[],
  filters: { regionNumber?: number; city?: string; slot?: RegionalSlot } = {},
): RegionalPosition[] {
  const cityNeedle = filters.city?.trim().toLocaleUpperCase("pt-BR");
  return positions
    .filter((position) =>
      (filters.regionNumber === undefined || position.regionNumber === filters.regionNumber) &&
      (filters.slot === undefined || position.slot === filters.slot) &&
      (!cityNeedle || position.city.toLocaleUpperCase("pt-BR").includes(cityNeedle)),
    )
    .sort(compareRegionalPositions);
}
