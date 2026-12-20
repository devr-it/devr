/** Below this width Devr uses its phone layout (the `sm` breakpoint). */
const PHONE_MAX_WIDTH = 640;

export const isPhoneLayout = (width = window.innerWidth) => width < PHONE_MAX_WIDTH;
