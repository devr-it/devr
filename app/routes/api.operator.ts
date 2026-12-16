import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router';
import { platformApi } from '~/lib/.server/platform-route';

/* /api/operator/:action: the Devr Cloud operator dashboard's API. 404 in Community and for everyone else. */
export const loader = (args: LoaderFunctionArgs) => platformApi(args);
export const action = (args: ActionFunctionArgs) => platformApi(args);
