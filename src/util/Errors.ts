/** Expected failure (bad input, missing user, rate limit), shown to the moderator as-is. */
export class UserError extends Error {}

export class HttpError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

// keeps echoed user input inside Discord's message limit
export const shown = (input: string) => (input.length > 60 ? `${input.slice(0, 60)}…` : input);
