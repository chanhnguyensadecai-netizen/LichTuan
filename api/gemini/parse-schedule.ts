import { handleParseSchedule, type ApiRequestLike, type ApiResponseLike } from '../../server/parseScheduleHandler.ts';

export default async function handler(req: ApiRequestLike, res: ApiResponseLike) {
  await handleParseSchedule(req, res);
}
