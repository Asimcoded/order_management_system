import { IMAGE_CONTENT_TYPES, IMAGE_MAX_BYTES, type UploadTicketDto } from '@brewops/shared';
import { post } from './api';

/** Sends a picture straight to storage with a signed URL. Returns its key, to be attached next. */
export async function uploadPicture(file: File, requestPath: string): Promise<string> {
  if (!(IMAGE_CONTENT_TYPES as readonly string[]).includes(file.type))
    throw new Error('Choose a JPG, PNG or WebP picture');
  if (file.size > IMAGE_MAX_BYTES) throw new Error('Pictures can be at most 5 MB');
  const ticket = await post<UploadTicketDto>(requestPath, {
    contentType: file.type,
    size: file.size,
  });
  const res = await fetch(ticket.uploadUrl, { method: 'PUT', headers: ticket.headers, body: file });
  if (!res.ok) throw new Error('The upload was refused. Try again.');
  return ticket.key;
}
