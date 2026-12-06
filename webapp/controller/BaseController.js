sap.ui.define([
    "sap/ui/core/mvc/Controller",
    "sap/ui/core/UIComponent",
    "sap/ui/core/Fragment"
], function (Controller, UIComponent, Fragment) {
    "use strict";

    return Controller.extend("zmmaipr.controller.BaseController", {

        /**
         * Convenience method for accessing the router.
         * @public
         * @returns {sap.m.routing.Router} the router for this component
         */
        getRouter: function () {
            return UIComponent.getRouterFor(this);
        },

        /**
         * Convenience method for getting the view model by name.
         * @public
         * @param {string} [sName] the model name
         * @returns {sap.ui.model.Model} the model instance
         */
        getModel: function (sName) {
            return this.getView().getModel(sName);
        },

        /**
         * Convenience method for the client side application state.
         * @public
         * @returns {sap.ui.model.json.JSONModel} the "app" model
         */
        getAppModel: function () {
            return this.getOwnerComponent().getModel("app");
        },

        /**
         * Getter for the resource bundle.
         * @public
         * @returns {sap.base.i18n.ResourceBundle} the resource bundle of the component
         */
        getResourceBundle: function () {
            return this.getOwnerComponent().getModel("i18n").getResourceBundle();
        },

        /**
         * Reads a translated text.
         * @public
         * @param {string} sKey key in i18n.properties
         * @param {any[]} [aArgs] placeholder values
         * @returns {string} the translated text
         */
        getText: function (sKey, aArgs) {
            return this.getResourceBundle().getText(sKey, aArgs);
        },

        /**
         * Loads a dialog fragment once and reuses the instance afterwards.
         * The fragment gets the view id as prefix, so this.byId finds its controls.
         * @public
         * @param {string} sFragmentName fully qualified fragment name
         * @returns {Promise<sap.ui.core.Control>} resolves with the dialog
         */
        getDialog: function (sFragmentName) {
            this._mDialogs = this._mDialogs || {};

            if (!this._mDialogs[sFragmentName]) {
                this._mDialogs[sFragmentName] = Fragment.load({
                    id: this.getView().getId(),
                    name: sFragmentName,
                    controller: this
                }).then(function (oDialog) {
                    oDialog.addStyleClass(this.getOwnerComponent().getContentDensityClass());
                    this.getView().addDependent(oDialog);
                    return oDialog;
                }.bind(this));
            }

            return this._mDialogs[sFragmentName];
        }

    });
});
