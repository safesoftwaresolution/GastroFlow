const LandingSettingsService = require('../../../../services/Admin/LandingSettingsService');

// The landing copy now lives in the view; only the legal texts stay editable from the superadmin panel.
const CLAVES_LEGALES = ['privacy_policy', 'terms_conditions', 'cookies_policy', 'refund_policy'];

class LandingController {
    /**
     * Render the landing page settings editor backoffice UI.
     */
    static async index(req, res) {
        try {
            const settings = await LandingSettingsService.getAll();
            res.render('admin/landing/editor', {
                user: req.user,
                settings,
                currentAdminPage: 'landing',
                success: req.query.success === 'true',
                error: req.query.error || null
            });
        } catch (error) {
            console.error('Error rendering landing editor:', error);
            res.status(500).render('errors/generic', {
                error: { message: 'Error al cargar el editor de la landing page' }
            });
        }
    }

    /**
     * Update the legal texts and redirect back to the editor. Any other key in the body is ignored.
     */
    static async update(req, res) {
        try {
            const body = req.body || {};
            const settingsToUpdate = {};
            for (const clave of CLAVES_LEGALES) {
                if (typeof body[clave] === 'string') {
                    settingsToUpdate[clave] = body[clave];
                }
            }

            await LandingSettingsService.update(settingsToUpdate);

            res.redirect('/admin/landing?success=true');
        } catch (error) {
            console.error('Error updating landing settings:', error);
            res.redirect(`/admin/landing?error=${encodeURIComponent('Error al guardar la configuración')}`);
        }
    }
}

module.exports = LandingController;
