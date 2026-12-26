import { readRoomInvite, inviteParameters } from './room-invite.js';

const invite = readRoomInvite(new URL(location.href));
const destination = new URL('music.html', location.href);
destination.hash = invite && !invite.invalid ? inviteParameters(invite) : 'code=';
location.replace(destination.href);
