import { Button } from "@mantine/core";
import {
	type ErrorComponentProps,
	Link,
	useLocation,
	useRouter,
} from "@tanstack/react-router";
import { PanelError } from "./api.ts";
import { Block, PageTitle } from "./console.tsx";
import { isCause, Signin } from "./signin.tsx";

// The page for a call the panel didn't answer with success. A 401 shows the
// sign-in in place, and the sign-in comes back to this address.
export function PanelErrorView({ error }: ErrorComponentProps) {
	const router = useRouter();
	const { href } = useLocation();
	const status = error instanceof PanelError ? error.status : 0;
	if (status === 401 && error instanceof PanelError)
		return (
			<Signin
				cause={isCause(error.signinCause) ? error.signinCause : undefined}
				next={href}
			/>
		);
	if (status === 403) return <NoAccess />;
	const [title, message] =
		status === 502
			? [
					"The forum did not answer",
					"Cavbot2 could not reach the forum. Nothing changed and you are still signed in.",
				]
			: status === 503
				? [
						"Discord hasn't sent the server's roles yet",
						"Cavbot2 is still connecting to Discord. Nothing changed. Try again in a moment.",
					]
				: [
						"The panel could not finish this",
						"Cavbot2 hit a fault of its own and stopped before it finished. Try again shows the page as it stands now.",
					];
	return (
		<>
			<PageTitle title={title} />
			<div className="narrow">
				<Block
					footer={
						<Button onClick={() => router.invalidate()}>Try again</Button>
					}
				>
					<div className="block-row">{message}</div>
				</Block>
			</div>
		</>
	);
}

export function NoAccess() {
	return (
		<>
			<PageTitle title="No access" />
			<div className="narrow">
				<Block>
					<div className="block-row">
						Your forum groups don't allow this. Nothing changed.
					</div>
				</Block>
			</div>
		</>
	);
}

export function NotFound() {
	return (
		<>
			<PageTitle title="Page not found" />
			<div className="narrow">
				<Block
					footer={
						<Button component={Link} to="/">
							Go to the panel
						</Button>
					}
				>
					<div className="block-row">
						The panel has no page at this address.
					</div>
				</Block>
			</div>
		</>
	);
}
