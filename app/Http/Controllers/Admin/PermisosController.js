const PermisoRepository = require('../../../../repositories/Admin/PermisoRepository');
const TenantService = require('../../../../services/Admin/TenantService');
const { responderError } = require('../../../../utils/errors');

class PermisosController {
    // GET /admin/permisos
    static async index(req, res) {
        try {
            const tenants = await TenantService.getAllTenants();
            const secciones = await PermisoRepository.getPermisosAgrupadosPorSeccion();
            const activeTenantId = Number(req.query.tenantId) || tenants[0]?.id || null;
            const usuarios = activeTenantId ? await PermisoRepository.getUsuariosByTenantId(activeTenantId) : [];

            const roles = await PermisoRepository.getAllRoles();
            const rolePresets = {};
            for (const r of roles) {
                if (r.nombre !== 'superadmin') {
                    rolePresets[r.nombre] = await PermisoRepository.getPermisoIdsByRol(r.id);
                }
            }

            res.render('admin/permisos', {
                user: req.user,
                tenants,
                secciones,
                usuarios,
                activeTenantId,
                rolePresets
            });
        } catch (error) {
            console.error('Error al cargar permisos:', error);
            res.status(500).render('errors/internal', { error });
        }
    }

    // GET /admin/permisos/usuarios
    static async listUsuarios(req, res) {
        try {
            const tenantId = Number.parseInt(req.query.tenantId, 10);
            if (!tenantId) {
                return res.json({ usuarios: [] });
            }
            const usuarios = await PermisoRepository.getUsuariosByTenantId(tenantId);
            res.json({ usuarios });
        } catch (error) {
            responderError(res, error, 'Error al listar usuarios');
        }
    }

    // GET /admin/permisos/usuario/:userId
    static async getUsuarioPermisos(req, res) {
        try {
            const userId = Number.parseInt(req.params.userId, 10);
            if (!userId) {
                return res.status(400).json({ error: 'userId inválido' });
            }
            const permisoIds = await PermisoRepository.getEffectivePermisoIdsByUser(userId);
            res.json({ permiso_ids: permisoIds });
        } catch (error) {
            responderError(res, error, 'Error al cargar permisos del usuario');
        }
    }

    // PUT /admin/permisos/usuario/:userId
    static async updateUsuarioPermisos(req, res) {
        try {
            const userId = Number.parseInt(req.params.userId, 10);
            const permisoIds = Array.isArray(req.body.permiso_ids)
                ? req.body.permiso_ids.map(id => Number.parseInt(id, 10)).filter(id => !Number.isNaN(id))
                : [];
            if (!userId) {
                return res.status(400).json({ error: 'userId inválido' });
            }
            await PermisoRepository.setPermisosForUser(userId, permisoIds);
            res.json({ success: true, message: 'Permisos guardados. Los cambios se aplican al instante.' });
        } catch (error) {
            responderError(res, error, 'Error al actualizar permisos del usuario');
        }
    }
}

module.exports = PermisosController;
