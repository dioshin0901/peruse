// app/services/figureStorage.ts
// NEW (Step 4): saving, showing and deleting cropped figure images in Supabase Storage.
//
// Figures cropped from your PDF are saved as PNG files in the same private
// bucket as the PDFs, in a folder per paper:
//   <your user id>/<paper id>/figures/fig2.png
// Starting with your user id matters: your Storage security rule only allows
// files inside your own folder, so these are covered by it automatically.

import { supabase } from './supabaseClient';

const BUCKET = 'papers'; // the same bucket as the PDFs (see paperRepository.ts)
const SIGNED_URL_SECONDS = 60 * 60; // temporary links last 1 hour, like the PDF's

// The logged-in user's id, needed at the start of every path.
async function currentUserId(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  const userId = data.session?.user.id;
  if (!userId) throw new Error('You need to be signed in to save figures.');
  return userId;
}

// The folder holding one paper's figures.
async function figureFolder(paperId: string): Promise<string> {
  return `${await currentUserId()}/${paperId}/figures`;
}

/**
 * Save one cropped figure. Returns the Storage path it was saved at,
 * which is what goes into the reading document (figure.crop).
 * @param name - a file-safe name for the figure, e.g. "fig2" or "edfig1"
 */
export async function uploadFigureImage(
  paperId: string,
  name: string,
  image: Blob
): Promise<string> {
  const type = image.type || 'image/png';
  const extension = type === 'image/jpeg' ? 'jpg' : type.split('/')[1]; // "image/gif" → "gif"
  const path = `${await figureFolder(paperId)}/${name}.${extension}`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, image, {
    contentType: type,
    upsert: false,
  });
  if (error) throw error;
  return path;
}

/**
 * Temporary links for many saved figures at once.
 * Returns an object mapping each path to its link: { "…/fig2.png": "https://…" }.
 * One request for all of a paper's figures, instead of one per figure.
 */
export async function getFigureImageUrls(
  paths: string[]
): Promise<Record<string, string>> {
  if (paths.length === 0) return {};
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUrls(paths, SIGNED_URL_SECONDS);
  if (error) throw error;

  const urls: Record<string, string> = {};
  for (const item of data ?? []) {
    if (item.path && item.signedUrl) urls[item.path] = item.signedUrl;
  }
  return urls;
}

/**
 * Delete all of one paper's saved figures.
 * Used when a paper is deleted, and before its figures are cropped again.
 */
export async function deleteFigureImages(paperId: string): Promise<void> {
  const folder = await figureFolder(paperId);
  // Storage has no "delete folder", so: list the files, then delete them.
  const { data, error } = await supabase.storage.from(BUCKET).list(folder);
  if (error) throw error;
  if (!data || data.length === 0) return;

  const paths = data.map((file: { name: string }) => `${folder}/${file.name}`);
  const { error: removeError } = await supabase.storage
    .from(BUCKET)
    .remove(paths);
  if (removeError) throw removeError;
}
