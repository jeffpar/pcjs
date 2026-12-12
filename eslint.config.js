/**
 * @fileoverview ESLint configuration
 *
 * This replaces .eslintrc.json, which ESLint 9 and later no longer read.  The rules are the same, except that
 * ESLint's own require-jsdoc rule (removed in ESLint 9) has been replaced by the equivalent rule in eslint-plugin-jsdoc.
 */

import jsdoc from "eslint-plugin-jsdoc";

export default [
    {
        languageOptions: {
            ecmaVersion: 13,
            sourceType: "module"
        },
        plugins: {
            jsdoc
        },
        rules: {
            "semi": ["error", "always"],
            "curly": ["error", "multi-line"],
            "sort-imports": "off",
            "lines-between-class-members": "off",
            "no-useless-constructor": "off",
            "jsdoc/require-jsdoc": ["error", {
                "require": {
                    "FunctionDeclaration": true,
                    "MethodDefinition": true,
                    "ClassDeclaration": true,
                    "ArrowFunctionExpression": false,
                    "FunctionExpression": false
                }
            }]
        }
    }
];
