// Movement and collision bounds for the OSM-backed Jakarta play area.
export const ISLAND_BOUNDS = { minX: -6000, maxX: 6000, minZ: -10000, maxZ: 7000, sidewalkHeight: 0 };
export const CENTRAL_PARK_BOUNDS = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
export const getIslandBoundsAtZ = () => ({ westX: ISLAND_BOUNDS.minX, eastX: ISLAND_BOUNDS.maxX });
export const blockAt = () => null;
export const streetZ = () => 0;
export const isTypingInField = (event) => Boolean(event.target && (event.target.tagName === 'INPUT' || event.target.tagName === 'SELECT'));
