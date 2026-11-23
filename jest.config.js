/**
 * Configuración de Jest para tests unitarios e integración
 * Cobertura sobre app lógica: services, repositories, utils, middleware
 */

module.exports = {
    testEnvironment: 'node',
    testMatch: ['**/tests/**/*.test.js', '**/tests/**/*.spec.js'],
    collectCoverageFrom: [
        'services/**/*.js',
        'repositories/**/*.js',
        'middleware/**/*.js',
        'utils/**/*.js',
        '!**/node_modules/**',
        '!**/tests/**',
        '!**/stress-tests/**'
    ],
    coverageDirectory: 'coverage',
    coverageReporters: ['text', 'text-summary', 'html', 'lcov'],
    coverageThreshold: {
        global: {
            branches: 48,
            functions: 50,
            lines: 57,
            statements: 57
        }
    },
    verbose: true,
    testPathIgnorePatterns: ['/node_modules/', '/stress-tests/', '/tests/e2e/'],
    setupFilesAfterEnv: ['<rootDir>/tests/setup.js'],
    modulePathIgnorePatterns: ['<rootDir>/dist/']
};
