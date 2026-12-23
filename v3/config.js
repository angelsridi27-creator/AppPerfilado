// Configuración de la PWA de Perfilado v3.
// API_URL: dirección /exec de la implementación web del Apps Script de la planilla "App_Perfilado_v3".
// Usuarios: los mismos del Portal de Mantenimiento (Firebase, proyecto real ot-cuadrillas). La clave de la API
// no es secreta: identifica el proyecto. Quién puede usar la app se habilita en el portal (Usuarios → Perfilado).
window.PERFILADO_CONFIG = Object.freeze({
  VERSION: '3.4.0',
  // Lectura por debajo de este valor se pinta en naranja ("bajo") en el dibujo de la cadena. null = sin marcar.
  UMBRAL_BAJO: null,
  FIREBASE_API_KEY: 'AIzaSyBGU7LNm1I36GN_vjzOmEHO6yVB1oClMFo',
  DOMINIO_USUARIOS: 'cuadrillas.app',
  AUTH_URL: 'https://identitytoolkit.googleapis.com/v1',
  TOKEN_URL: 'https://securetoken.googleapis.com/v1',
  API_URL: 'https://script.google.com/macros/s/AKfycbzw2JylXfM507C5gwJeq1E3pua4jb9VPdMoYlEnHiv6PgRt5-OQyxfH4yjwlwrthv8eCA/exec'
});
