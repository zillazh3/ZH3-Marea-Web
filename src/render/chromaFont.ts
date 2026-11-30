import antonUrl from './fonts/Anton-Regular.ttf?url';

export async function loadAnton(): Promise<ArrayBuffer | null> {
  try {
    const response = await fetch(antonUrl);
    if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
    return await response.arrayBuffer();
  } catch (error) {
    console.warn('Chroma Kinetic could not load Anton. Using Inter Tight.', error);
    return null;
  }
}
