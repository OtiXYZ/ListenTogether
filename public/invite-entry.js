import { readRoomInvite, inviteParameters } from './room-invite.js';

const invite = readRoomInvite(new URL(location.href));
const destination = new URL('music.html', location.href);
destination.hash = invite?.code ? inviteParameters(invite) : 'code=';
location.replace(destination.href);
