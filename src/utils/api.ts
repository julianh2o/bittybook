const API_PORT = 2999;

export const getApiBaseUrl = (): string => {
	// The CRA dev server (port 2998) talks to the API on its own port; everything else (production,
	// a local `yarn start`, the Docker image on any port) is same-origin.
	if (window.location.port === '2998') {
		return `${window.location.protocol}//${window.location.hostname}:${API_PORT}`;
	}
	return window.location.origin;
};
