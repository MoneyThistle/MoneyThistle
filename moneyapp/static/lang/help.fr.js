// Aide de MoneyThistle en français (Canada). Traduite par IA; pas encore vérifiée par une personne de langue maternelle.
"use strict";
I18N.helpText({
  guides: {
    about: { title: "À propos de MoneyThistle", body: `
      <p><b>Pourquoi il existe.</b> Pendant des années, Microsoft Money Plus Sunset a été le dernier d'une bonne chose : un logiciel
      de finances gratuit et hors ligne qui gardait tout sur votre propre ordinateur. Microsoft a cessé de faire Money il y a
      longtemps, et l'édition Sunset ne fait que vieillir. MoneyThistle est né du souhait d'une famille de garder cette façon de
      faire, en plus simple : les mêmes comptes, registres, factures, budget et rapports, qui tournent à la maison (sur un
      ordinateur, un serveur domestique ou dans Docker), ouverts dans n'importe quel navigateur sur les ordinateurs et téléphones
      de la famille, sans connexion aux banques, et avec des sauvegardes automatiques vers Nextcloud ou ailleurs. Il est fait pour
      que tout le monde dans la famille puisse l'utiliser, pas seulement la personne qui l'a installé.</p>
      <p>Il a été construit après avoir étudié le comportement de Money Plus Sunset (ses catégories, types de comptes, calendriers
      de factures et règles de sauvegarde), puis écrit de zéro; il ne contient aucun code de Microsoft.</p>
      <p><b>Comment il a été fait : « vibe coding ».</b> Pour être clair dès le départ : MoneyThistle a été écrit par une IA.
      Presque tout son code, ses écrans, cette Aide et ses tests automatisés ont été produits par Claude, d'Anthropic, à partir de
      demandes en langage courant. Son responsable humain a décidé ce qu'il devait faire et comment il devait se sentir, a utilisé
      et testé chaque fonction, a signalé ce qui n'allait pas et a redemandé jusqu'à ce que ça marche. Le responsable n'a pas revu
      le code ligne par ligne.</p>
      <p><b>Ce que ça veut dire pour vous.</b> MoneyThistle a une série de tests automatisés et un vrai usage quotidien derrière
      lui, mais aucune revue de code professionnelle ni audit de sécurité. Donc :</p>
      <ul>
        <li>Gardez des sauvegardes (MoneyThistle les fait tout seul; vérifiez de temps en temps qu'elles sont vérifiées).</li>
        <li>Gardez-le sur votre réseau domestique ou Tailscale, jamais ouvert à l'Internet public.</li>
        <li>Comparez les chiffres importants avec vos relevés bancaires et de carte, comme avec n'importe quel logiciel de finances.</li>
        <li>Si vous savez lire du code : les revues, rapports de bogues et correctifs sont les bienvenus.</li>
      </ul>
      <p><b>Logiciel libre.</b> MoneyThistle est libre et à code source ouvert sous la GNU AGPL-3.0, et il vient sans aucune
      garantie. Vous pouvez l'utiliser, le modifier et le partager; une version modifiée que vous offrez à d'autres, aussi comme
      site Web, doit partager ses changements. Le lien en bas de chaque page télécharge le code source exact de cette copie. Il ne
      prend aucune donnée de vous et n'envoie rien nulle part, sauf là où vous le lui dites (vos sauvegardes et notifications).</p>` },
    start: { title: "Pour commencer", body: `
      <p>MoneyThistle garde l'argent de votre ménage en un seul endroit : les comptes et leurs registres, les factures et dépôts
      dans un calendrier, un budget mensuel, des rapports et des sauvegardes automatiques. Il n'y a pas de connexion à la banque :
      vous tapez les écritures, ou les importez d'un fichier que votre banque vous laisse télécharger.</p>
      <ol>
        <li><b>Ajoutez vos comptes</b> (Comptes → Nouveau) : chèques, épargne, cartes de crédit, prêts, placements.
          Entrez le solde de chacun à une date et, pour les cartes et les prêts, ce que vous devez.</li>
        <li><b>Mettez les factures et paies régulières au calendrier</b> (Factures et dépôts) pour que l'accueil montre ce qui
          s'en vient et que le budget sache à quoi s'attendre.</li>
        <li><b>Inscrivez ce qui se passe</b> dans le registre de chaque compte, ou avec l'<a href="#/help/quick">Ajout rapide</a>
          sur votre téléphone.</li>
        <li><b>Activez les sauvegardes</b> (Sauvegardes) : un dossier et, idéalement, Nextcloud ou un autre serveur WebDAV aussi.</li>
      </ol>
      <p>Personnalisez l'accueil avec <b>Personnaliser</b> sur la page d'accueil. Refaites la visite quand vous voulez à partir de cette page d'aide.</p>
      <p><b>Langue :</b> la première carte de la visite indique la langue, déjà celle demandée par votre navigateur; choisissez-en une autre et la visite (et MoneyThistle) passent à celle-ci. Paramètres → Apparence la change en tout temps.</p>` },
    register: { title: "Les comptes et le registre", body: `
      <p>Chaque compte a un <b>registre</b> : chaque écriture avec sa date, son bénéficiaire, sa catégorie, son montant et le solde
      courant. Tapez-en une nouvelle sur la ligne du bas : choisissez <b>Retrait</b> ou <b>Dépôt</b>, puis le bénéficiaire;
      MoneyThistle se souvient de la catégorie et du montant habituels de chaque bénéficiaire.</p>
      <ul>
        <li><b>Noms :</b> deux comptes d'un même environnement ne peuvent pas porter le même nom (majuscules et espaces mis à part), comptes clôturés compris; le nom d'un compte supprimé redevient libre. Pour deux cartes ou comptes à la même banque, ajoutez les 4 derniers chiffres : <i>Compte courant Banque - 1234</i>.</li>
        <li><b>Modifier une écriture :</b> cliquez-la dans le registre. Elle s'affiche sur la ligne du bas, verrouillée; choisissez
          <b>Modifier l'opération</b>, changez-la, puis <b>Enregistrer les changements</b> (ou <b>Annuler</b>). La poubelle la supprime.</li>
        <li><b>Les talons de paie et paiements répartis</b> tiennent sur une ligne; <i>▸ parties</i> montre chaque partie
          (impôts, retenues, capital et intérêts), et un clic sur la ligne l'ouvre. Fermez toute fenêtre avec ✕, Échap ou un
          clic à côté : si quelque chose a changé, elle demande d'abord s'il faut enregistrer.</li>
        <li><b>Transferts :</b> choisissez <b>Transfert</b> dans la ligne sous le registre, puis le compte d'où part l'argent et celui
          où il va. L'un des deux est toujours le compte où vous êtes. L'opération correspondante s'ajoute toute seule à l'autre compte.
          Entre deux devises, saisissez aussi le montant qui arrive. Les comptes proposés sont ceux de la vue choisie en haut de la page.</li>
        <li><b>Une opération pas encore terminée</b> reste ouverte quand vous changez la vue en haut, tant que la vue contient son compte.
          Un compte choisi qui n'est pas dans la nouvelle vue est retiré, et le formulaire le dit. Aller ailleurs demande d'abord, puis l'efface.</li>
        <li><b>Écritures ventilées</b> (un paiement de prêt, un talon de paie) s'affichent comme une ligne avec leurs parties dessous.</li>
        <li><b>Montant et couleurs :</b> une seule colonne Montant : <b>+</b> est l'argent qui entre dans ce compte, <b>-</b>
          celui qui en sort (un transfert est + dans le compte où il arrive et - dans celui qu'il quitte). Le signe et les
          barres des deux côtés de chaque ligne prennent les couleurs que Factures et dépôts utilise pour l'argent qui entre
          et qui sort. Une écriture sur deux est un peu teintée, pour suivre une ligne d'un bout à l'autre.</li>
        <li><b>Datées après aujourd'hui :</b> les écritures des jours à venir ont des barres jaunes des deux côtés et un fond
          teinté, pour bien séparer le passé de l'avenir.</li>
        <li><b>Plusieurs écritures à la fois :</b> appuyez longuement sur une écriture (ou gardez le bouton de la souris
          enfoncé) pour commencer à sélectionner : des cases apparaissent à gauche. Cliquez ou touchez des écritures pour les
          ajouter ou les retirer, Maj+clic pour prendre tout depuis la première (sur un téléphone, appui long sur une deuxième
          écriture), ou cochez la case du haut pour tout. La ligne du bas les change alors toutes : Catégorie, N°, Mémo et
          État (Compensé ou Rapproché). Le montant, la date et le bénéficiaire se changent une écriture à la fois, et rien ne
          se supprime en bloc. Avant d'appliquer, elle dit combien changent, lesquelles sont laissées de côté et pourquoi
          (compensées ou rapprochées : verrouillées; transferts, paiements répartis et paies gardent leur catégorie; une
          catégorie ne va qu'aux écritures de sa sorte), et leur total. <b>Effacer la sélection</b>, Échap, une autre page
          ou un filtre y met fin.</li>
        <li><b>Clic droit sur une écriture</b> (sur un ordinateur) pour un menu : Modifier, Marquer compensé, rapproché ou
          non compensé, Filtrer sur ce bénéficiaire ou cette catégorie, Sélectionner, Dupliquer (une copie datée
          d'aujourd'hui; pour un paiement réparti ou un talon de paie, son formulaire rempli depuis celui-là), Rendre récurrent (la fiche de Factures et dépôts, remplie depuis l'écriture, sa prochaine date une
          période plus tard), Déplacer vers un autre compte (pas pour un transfert, ni pour une écriture compensée ou
          rapprochée; une écriture venue d'un élément planifié reste inscrite) et Supprimer. Un transfert propose aussi Aller
          à l'autre compte; une écriture d'un élément planifié, Ouvrir dans Factures et dépôts. Avec plusieurs écritures
          sélectionnées, un clic droit sur l'une d'elles montre ce qui s'applique à toutes. Tout ce que fait le menu se fait
          aussi sans lui.</li>
        <li><b>Annuler :</b> le bouton du haut annule la dernière action de cette page (jusqu'à cinq, la plus récente
          d'abord), après confirmation : une modification, une suppression, un déplacement, un changement de plusieurs
          écritures, un élément planifié créé. Gardez le pointeur dessus pour voir les autres. Une suppression annulée revient en entier (toujours
          inscrite pour son élément planifié, un talon de paie reste un talon de paie). Si ce qu'elle annulerait a
          changé depuis, ou est maintenant compensé ou rapproché, elle attend et dit pourquoi. Annuler dure jusqu'à la
          déconnexion ou un changement d'environnement; pour plus ancien, il y a les sauvegardes.</li>
        <li><b>Au retour :</b> tant que le navigateur reste ouvert, Comptes, Rapports, Factures et dépôts et Paramètres
          s'ouvrent là où vous les avez laissés (le dernier compte, rapport ou section). Une nouvelle session du navigateur
          repart de la première page de chacun.</li>
        <li><b>Ordre :</b> « Plus récentes d'abord » inverse l'ordre. Les écritures d'une même journée peuvent changer d'ordre : ouvrez le 🔒 en tête de la colonne des poignées (à gauche de C), puis faites glisser une écriture par sa poignée (sur un téléphone, ▲ ▼).</li>
        <li><b>Filtres :</b> le petit entonnoir dans l'en-tête d'une colonne ouvre un petit panneau juste dessous. Bénéficiaire,
          Catégorie et Mémo listent leurs valeurs des 90 derniers jours : cochez celles à montrer (n'importe laquelle). Taper dans
          <b>Trouver</b> cherche toutes les valeurs du compte et ne fait que réduire la liste; <b>Entrée</b> coche tout ce qui est
          affiché et ferme le panneau (dans Date et Montant aussi, Entrée applique et ferme), et les valeurs cochées restent en haut. État coche Compensé, Rapproché ou Non compensé. Date prend un seul
          choix : N'importe quelle date, 7 derniers jours, 30 derniers jours, Ce mois-ci, Le mois dernier, un mois, ou Du et Au
          (un seul jour : le même jour dans les deux). Montant prend Égal à ou Du et Au, dans les deux sens, avec Entrée ou Sortie
          pour un seul sens. Dans Date et Montant, le dernier choix touché est le filtre. Les colonnes et la recherche
          s'appliquent ensemble. Tant que quelque chose filtre la liste, un entonnoir avec un petit x paraît à gauche de la
          recherche : il efface tout d'un coup (Échap dans la recherche aussi). Sur un téléphone, utilisez <b>Filtres</b> à cet
          endroit.</li>
        <li><b>Compensé et rapproché :</b> cliquez la colonne d'état pour marquer une écriture compensée (C) ou rapprochée (R).
          <b>Concilier le compte</b> vous guide pour faire correspondre un relevé.
          Une écriture compensée ou rapprochée est verrouillée : seul son état peut changer (entre C et R). Pour changer
          autre chose, ou la supprimer, marquez-la d'abord comme non compensée (une écriture à la fois, après confirmation).</li>
        <li><b>Détails du compte</b> gardent la banque, le numéro de compte, le site Web, le téléphone et le taux d'intérêt et, pour
          les cartes, la limite et les jours du relevé.</li>
        <li><b>Favoris et ordre :</b> cliquez sur le ☆ à côté d'un compte dans la liste pour en faire un favori (★); les favoris passent en tête de leur groupe.
          Pour changer l'ordre, ouvrez le 🔒 en haut de la liste (le même verrou sert partout où l'on peut changer l'ordre), faites glisser un compte (sur un téléphone, ▲ ▼), puis verrouillez de nouveau; quitter Comptes le verrouille aussi.
          Favoris et ordre sont à vous seul : chaque personne qui utilise les mêmes comptes garde les siens.</li>
        <li><b>Une paie avec son talon :</b> un clic l'affiche dans la ligne du bas comme toute opération, avec <b>Reçus</b> (gardez-y le PDF du talon de paie)
          et <b>Talon de paie</b>, qui ouvre le talon. L'étiquette verte <b>Talon de paie</b> sur la ligne l'ouvre directement.</li>
              <li><b>Nouveau :</b> un seul bouton pour tout nouveau compte : choisissez un compte bancaire, une carte de crédit, un prêt, un compte de placement ou de retraite, ou un bien.</li>
        <li><b>Changer l'ordre est un mode :</b> tant qu'un 🔒 est ouvert, les éléments eux-mêmes ne réagissent pas (aucune opération ne s'ouvre, les étoiles et la marque C/R ne changent pas); seules les poignées (▲ ▼ sur un téléphone) déplacent. Verrouillez de nouveau, appuyez sur Échap ou quittez la page pour en sortir.</li>
        <li><b>Un paiement réparti</b> (capital et intérêts d'un prêt, une répartition) s'affiche dans la ligne du bas comme toute opération; <b>Ouvrir le paiement</b> montre ses parties et sa date.</li>
        <li><b>Répartir l'opération</b> (sur la ligne du bas d'une opération), ou un clic sur <b>Split</b> d'un paiement réparti
          dans le registre, ouvre l'éditeur de répartition. Répartissez après coup une facture, un dépôt ou un relevé de carte par
          catégorie, ou changez les parties d'une répartition : en ajouter, en retirer, changer une catégorie ou un montant. Le
          total reste le même (changez-le en modifiant l'opération); ce que vous ne placez pas reste dans la première ligne, ou,
          pour une répartition tapée partie par partie, la différence doit être nulle. <b>Retirer la répartition</b> en refait une
          seule opération. Un simple dépôt peut recevoir un <b>talon de paie</b> de la même façon (choisissez Paie) : il devient
          alors une paie, et <b>Retirer le talon de paie</b> dans le talon le refait simple dépôt. Avant d'enregistrer, vous
          pouvez passer de l'un à l'autre; ensuite, le genre reste. Modifier une opération d'un élément planifié ne change pas
          l'élément. Pas pour les opérations compensées ou rapprochées, les transferts ni les paiements de prêt (leurs parties
          sont le capital et les intérêts).</li>
      </ul>` },
    balances: { title: "Solde et solde compensé", body: `
      <p>Un compte a trois montants.</p>
      <ul>
        <li><b>Solde compensé</b> : les opérations marquées compensées (C) ou rapprochées (R), datées d'aujourd'hui ou avant : ce que la banque a déjà compté. C'est celui à comparer au solde de la banque. Il paraît dans le registre et sur la page Comptes.</li>
        <li><b>Solde actuel</b> : tout ce qui est daté d'aujourd'hui ou avant, compensé ou non. Chaque liste de comptes le montre (l'accueil, la page Comptes, la liste à côté de chaque registre), et la valeur nette et les prévisions partent de lui. C'est pourquoi l'accueil indique <i>Au jour d'aujourd'hui</i>.</li>
        <li><b>Solde du registre</b> : chaque opération du registre, y compris celles datées après aujourd'hui (une facture inscrite d'avance, par exemple). Il paraît en haut du registre (comme <i>Solde</i>) et sur la page Comptes.</li>
        <li><b>Pourquoi ils diffèrent :</b> les chèques pas encore encaissés, les achats par carte en attente et les dépôts pas encore inscrits comptent dans le solde actuel mais pas dans le solde compensé; les opérations datées après aujourd'hui ne comptent que dans le solde du registre.</li>
        <li><b>Quand y regarder de plus près :</b> un écart qui va et vient est normal. Un écart qui grandit sans cesse, ou des opérations vieilles de plusieurs semaines toujours pas compensées, signale souvent quelque chose qui n'est jamais arrivé à la banque ou qui a été inscrit deux fois.
          <b>Concilier le compte</b> parcourt un relevé et marque ce qui concorde. Un compte jamais rapproché montre un grand écart simplement parce que rien n'est encore marqué.</li>
      </ul>
      <p><b>Points de contrôle du solde</b> (comptes chèques, d'épargne et d'espèces) : un point de contrôle du solde inscrit
      le solde affiché par votre banque. Choisissez <b>Point de contrôle du solde</b> dans la ligne sous le registre et
      saisissez la date (aujourd'hui ou avant, jamais avant l'ouverture du compte) et le solde, avec un signe moins si le
      compte est à découvert. Une note est facultative et peut être changée à tout moment.</p>
      <ul>
        <li><b>À partir de là, le solde repart de lui.</b> Chaque solde (celui du registre, le solde compensé, le solde actuel, l'accueil, Comptes, Rapports, les prévisions) n'ajoute que ce qui vient après lui. Les opérations d'avant restent dans le registre et comptent toujours dans les rapports; elles n'atteignent simplement pas le solde au-delà. Ajouter, changer ou supprimer une opération d'avant change le solde juste avant lui, jamais son montant ni rien de ce qui suit.</li>
        <li><b>Ce n'est ni une entrée ni une sortie d'argent.</b> Il n'a ni montant ni catégorie : aucun rapport, budget ou moyenne d'élément planifié ne le compte, et aucune différence n'est jamais calculée à partir de lui ni affichée.</li>
        <li><b>Sa place :</b> daté d'aujourd'hui, il se place après les opérations déjà inscrites ce jour-là, et celles ajoutées plus tard ce jour-là viennent après lui; daté d'avant, il se place en dernier dans sa journée. Il ne se déplace vers le haut ou le bas qu'à l'intérieur de sa journée (ouvrez le 🔒 au-dessus du registre), jamais vers une autre date.</li>
        <li><b>Toujours compensé, jamais verrouillé :</b> il compte de la même façon dans le solde compensé et dans le solde actuel, ne marque aucune autre opération comme compensée, et sa date, son solde et sa note peuvent toujours être changés. Le supprimer montre d'abord ce que serait le solde sans lui.</li>
        <li><b>Une opération que la banque compte plus tard :</b> un chèque fait avant un point de contrôle mais encaissé après ne pose pas de problème. Le solde de la banque ce jour-là ne le comprenait pas, et il reste avant le point de contrôle : le solde après le point de contrôle ne le compte donc pas, jusqu'à ce qu'un point de contrôle plus tard (inscrit une fois que la banque l'a compté) le fasse. Rien ne vous avertit ni ne le marque comme compensé.</li>
        <li><b>Concilier le compte</b> part du dernier point de contrôle daté du jour du relevé ou d'avant : les opérations jusqu'à lui ne font pas partie de ce relevé, et un point de contrôle n'est jamais à cocher.</li>
        <li><b>Exporter :</b> l'export CSV de MoneyThistle marque chaque point de contrôle (sa date, sa place dans la journée, son solde et sa note), et emménager ce fichier dans MoneyThistle les recrée. Les autres programmes n'ont pas de points de contrôle du solde : un fichier ouvert dans un autre programme les perd.</li>
      </ul>` },
    cards: { title: "Cartes de crédit", body: `
      <p>Chaque carte est tenue de l'une de deux façons (Détails du compte → <i>Comment tenez-vous cette carte?</i>) :</p>
      <ul>
        <li><b>Solde du relevé :</b> une fois par mois, vous entrez le solde du relevé; une écriture amène la carte à ce qu'elle
          doit. Avec le jour de fermeture rempli, l'accueil vous rappelle quand un relevé a fermé.
          Un relevé dit ce que la carte devait ce jour-là; ce n'est pas un achat. Un relevé daté d'avant le solde de
          départ de la carte est gardé comme dernier relevé et ne change rien (le solde de départ couvre déjà ce jour).
          <b>Répartir par catégorie</b> sur la fiche du relevé détaille les achats du mois : tout le montant commence dans la
          catégorie de la carte (<i>À quoi sert cette carte?</i>, ou aucune catégorie); chaque catégorie ajoutée (épicerie,
          voyages, les intérêts...) en retire son montant, et le reste y demeure. Les parties totalisent toujours l'écriture
          du relevé. Un mois où paiements et remboursements dépassent les achats n'est pas réparti, et un relevé inscrit de
          nouveau pour sa date revient avec sa répartition à vérifier.</li>
        <li><b>Chaque achat :</b> vous inscrivez chaque achat. Le budget par éléments prévus montre les achats du mois en attente,
          payés plus tard par le paiement de la carte, pour que rien ne compte deux fois.</li>
      </ul>
      <p><b>Payer une carte :</b> un transfert du compte chèques vers la carte. Un bouton propose le solde du dernier relevé (moins
      ce qui a été payé depuis). Cochez <i>Garder le paiement de la carte dans mon calendrier</i> pour avoir le paiement dans
      Factures et dépôts chaque mois le jour d'échéance. Inscrire un paiement prévu vers une carte tenue par solde de relevé
      (le sien, un transfert vers elle, ou un paiement depuis un autre de vos environnements) peut inclure le relevé.</p>
      <p><b>Le mois où comptent les dépenses par carte :</b> celui où elles sont inscrites pour la première fois. Sur une carte où
      vous entrez chaque achat, un achat compte le jour où il est fait. Sur une carte tenue par solde de relevé, le relevé compte à
      sa fermeture. Un paiement vers une carte en détails seulement compte le jour où il est payé, car c'est la première trace de
      cette dépense.</p>
      <p><b>Une carte pour un seul type de dépense</b> (soins admissibles HSA, dons, une entreprise) : choisissez-le sous
      <i>À quoi sert cette carte?</i>. Ses achats et relevés vont alors tout seuls dans cette catégorie.</p>
      <p><b>Dernier jour du mois :</b> entrez 31 comme jour de fermeture ou d'échéance. Les mois plus courts utilisent leur
      dernier jour; 29 et 30 fonctionnent de la même façon en février.</p>` },
    receipts: { title: "Reçus et autres fichiers", body: `
      <p>Gardez une photo du reçu, ou un PDF (une facture, une garantie, une facture médicale pour votre HSA), avec l'écriture à
      laquelle il appartient.</p>
      <ul>
        <li><b>Sur un téléphone :</b> sous une nouvelle écriture, <b>📷 Prendre une photo</b> ouvre l'appareil photo; la photo est
          jointe quand vous appuyez sur Inscrire. <b>Choisir une photo ou un fichier</b> en prend un que vous avez déjà.</li>
        <li><b>Plus tard :</b> choisissez l'écriture dans le registre puis <b>Reçus</b> pour en ajouter, les ouvrir, les
          télécharger ou les retirer. Les écritures avec quelque chose de joint montrent un trombone.</li>
        <li><b>Papiers gardés avec un compte :</b> sur une carte où vous n'inscrivez que les relevés et paiements, il n'y a pas
          d'écriture pour la télé que vous avez achetée. Choisissez <b>Papiers</b> sur la page du compte pour garder le reçu, la
          garantie ou le contrat avec le compte lui-même, avec sa date.</li>
        <li><b>Notes et mots-clés :</b> donnez à tout fichier une courte note (« Télé, garantie 2 ans, série 12345 ») en l'ajoutant,
          ou plus tard sous lui. Tout ce que vous tapez est enregistré quand vous quittez la case.</li>
        <li><b>Fichiers</b> (dans le menu) liste chaque reçu et papier de cet environnement, les plus récents d'abord. Cherchez avec
          n'importe quels mots de la note, du nom de fichier, du bénéficiaire ou du compte; limitez à un compte ou une période;
          cliquez une colonne pour trier.</li>
        <li>Les photos sont réduites avant l'envoi (environ 400 Ko au lieu de plusieurs Mo); un PDF peut faire jusqu'à 20 Mo.</li>
        <li>Les fichiers sont gardés dans le dossier de données et vont dans chaque sauvegarde, y compris Nextcloud.</li>
        <li>Supprimer une écriture met ses fichiers de côté pendant 60 jours, donc annuler la suppression (Historique) les ramène.</li>
              <li><b>Environnement :</b> Fichiers montre les fichiers des environnements affichés en haut de la page; décochez-en pour réduire, ou <i>Tous</i> pour chacun d'eux. Un reste toujours coché.</li>
      </ul>` },
    paystubs: { title: "Paies et talons de paie", body: `
      <p>Inscrivez une paie avec ce que vous savez. Le <b>salaire net</b> (ce qui est arrivé à la banque) suffit; le salaire brut
      et les retenues du talon peuvent venir maintenant ou plus tard. Dans le compte où arrive la paie, choisissez
      <b>Paie…</b> au-dessus de la ligne d'inscription. Seul le salaire net est requis.</p>
      <ul>
        <li><b>Autres retenues :</b> une fois le salaire brut ajouté, ce qui n'est pas détaillé (brut moins net moins les retenues
          tapées) est affiché et enregistré comme <b>Autres retenues</b>. Détaillez autant ou aussi peu que vous voulez; à 0 tout
          est détaillé. Si les retenues dépassent le brut moins le net, le talon ne peut pas être enregistré avant que les montants
          concordent.</li>
        <li><b>Ajouté après impôts :</b> de l'argent dans le salaire net qui n'est pas de la paie (un remboursement de dépenses, un
          remboursement). Ajoutez-le sous <b>+ Quelque chose ajouté après impôts</b> pour qu'il ne cache pas une retenue.</li>
        <li><b>Paies planifiées :</b> dans Factures et dépôts, cochez <b>C'est une paie</b> sur le dépôt (son montant est le salaire
          net, ou sa moyenne). À l'échéance, <b>Inscrire</b> propose <b>Inscrire seulement le salaire net</b> ou
          <b>Remplir le talon de paie</b>.</li>
        <li><b>Ajouter les détails plus tard :</b> une paie inscrite avec seulement son salaire net est marquée <b>Paie</b> dans le
          registre; ouvrez-la et choisissez <b>Ajouter les détails du talon de paie</b>. Ce que le talon verse dans ce compte doit être le montant déjà inscrit.</li>
        <li><b>Ce qui manque est signalé :</b> MoneyThistle apprend ce qui est habituel pour chaque employeur (net seulement, brut et
          net, ou chaque impôt et retenue) à partir de ses dernières paies. Une paie avec moins que d'habitude affiche <b>⚑</b> dans
          le registre (<i>salaire brut manquant</i>, <i>manquant : Medicare</i>, ou <i>220,00 $ non détaillés</i> quand les talons
          de cet employeur sont habituellement tout détaillés), et le rapport fiscal de fin d'année les liste sous
          <b>Paies à vérifier</b>. Si brut et net est votre habitude, les Autres retenues ne sont jamais signalées; si net seulement
          est votre habitude, rien ne l'est. <b>Complet tel quel</b> arrête le signalement pour une paie qui n'aura pas plus de détails.</li>
        <li>Chaque impôt ou retenue va dans une catégorie (Impôt fédéral sur le revenu, Assurances : Santé…) ou dans un de vos
          comptes (un REER/401(k), un HSA), où il apparaît comme argent qui entre. Vous ne suivez pas ce compte dans MoneyThistle? Utilisez plutôt
          <b>Épargne et placements</b> (Régime de retraite, Compte santé). Chaque nouveau talon commence comme une copie du
          dernier; pour suivre l'ordre de votre talon, ouvrez le 🔒 au-dessus des lignes et faites glisser une ligne par sa poignée (sur un téléphone, ▲ ▼; Alt+↑ ↓ fonctionne en tout temps).</li>
        <li><b>Paie versée dans plus d'un compte</b> (250 $ dans l'épargne, 3 210,14 $ dans le chèques) : sous <i>Déposé dans</i>,
          choisissez <i>+ Ajouter un compte</i> et entrez ce qui est arrivé dans chacun. La paie nette est leur total. Fonctionne
          aussi avec la paie nette seule. Le montant d'une paie planifiée peut être le total ou ce qui arrive dans son propre compte. Un dépôt planifié peut aussi avoir plusieurs comptes (Factures et dépôts, <i>+ Ajouter un compte</i>), chacun avec un
          montant fixe ou la moyenne de ce qu'il a reçu avant; ils sont enregistrés ensemble.</li>
        <li>Dans le budget, une paie compte à son salaire net. Les rapports montrent chaque ligne, et le rapport fiscal de fin
          d'année montre le brut vs le net de chaque employeur.</li>
      </ul>` },
    bills: { title: "Factures et dépôts (le calendrier)", body: `
      <p>Tout ce qui se répète : factures, paies, transferts vers l'épargne, paiements de prêt et de carte. Chaque élément a un
      compte, un montant et une fréquence, de quotidienne à annuelle (ou une seule fois). Un élément mensuel peut tomber le
      <b>dernier jour du mois</b>. Pour en ajouter un, choisissez <b>Nouveau ▾</b> et le genre : une facture, un dépôt ou un transfert
      (le genre peut encore changer dans la fenêtre). En inscrivant une occurrence, vous pouvez choisir un autre compte
      pour cette fois (une paie déposée dans l'épargne un mois) : elle compte toujours pour cet élément, qui garde son
      propre compte, celui qu'utilisent les prévisions.</p>
      <ul>
        <li><b>Inscrire</b> inscrit le prochain dans le registre (vous pouvez d'abord changer le montant et la date);
          pour passer un élément qui n'a pas eu lieu, choisissez <b>Sauter cette échéance</b> dans cette même fenêtre (offert pour la prochaine due, tout à gauche de ses boutons, loin d'Inscrire). Un reçu, relevé ou talon de paie peut l'accompagner : choisissez
          <b>Ajouter un reçu ou un fichier</b> (ou <b>Prendre une photo</b> sur un téléphone) avant d'inscrire.</li>
        <li><b>Répartir par catégorie</b> (factures et dépôts) : quand un paiement couvre plusieurs genres de dépenses cette
          fois (des courses qui sont épicerie et maison), ouvrez <i>Répartir par catégorie</i> sur la fiche d'inscription. La
          catégorie de l'élément commence avec tout le montant; chaque catégorie ajoutée en retire sa part, et le reste y
          demeure (une partie qui dépasse le montant ne peut pas être enregistrée). L'écriture devient un paiement réparti;
          l'élément garde une seule catégorie, et la prochaine fois les mêmes catégories reviennent, montants vides. Les
          transferts (paiements de carte compris : le registre de la carte a les catégories), les paiements de prêt et les
          paies ne se répartissent pas ainsi.</li>
        <li><b>Paiements de prêt</b>, depuis le bouton Payer du prêt ou d'ici, comptent comme inscrits comme tout élément :
          ils sont dans son historique, et en supprimer un rend ce paiement de nouveau dû.</li>
        <li><b>Montant variable :</b> le calendrier prévoit la moyenne des derniers inscrits.</li>
        <li><b>Automatique ⟳ :</b> marquez les éléments qui se font tout seuls (paiement automatique, dépôt direct). Choisissez
          <i>l'inscrire pour moi</i> et MoneyThistle inscrit chacun à sa date, marqué ⟳ dans le registre.</li>
        <li>L'accueil liste ce qui est bientôt dû; Rapports → Prévisions utilise le calendrier pour prévoir les soldes.</li>
        <li><b>À venir</b> montre chaque fois qu'un élément revient dans les jours choisis. Seul le premier peut être inscrit ou sauté; les suivants montrent ce qui s'en vient.
          Le compte le plus chargé vient en premier. Sur un écran large, les cartes remplissent deux colonnes de hauteur égale; sur un plus étroit, une seule.
          Sous chaque élément : ce que c'est, puis à quelle fréquence.</li>
        <li><b>Afficher les automatiques</b> (coché) montre aussi les éléments automatiques; décochez pour ne voir que ce qui demande votre attention. Votre choix est retenu sur tous vos appareils.</li>
        <li><b>Payer cette facture ↗</b> ouvre le site où la facture se paie : tapez-le sous <i>Plus d'options</i> (<i>Site pour la payer</i>). Les paiements de carte et de prêt utilisent le site des détails de la carte ou du prêt.
          Les dépôts et virements ont <b>Voir le compte ↗</b>, vers le site du compte. Les deux sont dans la fenêtre qu'ouvre <b>Inscrire</b> (sur l'Accueil, Factures et dépôts et Ajout rapide; les lignes n'ont que Inscrire) :
          le site s'ouvre dans un nouvel onglet et la fenêtre reste ouverte telle quelle, pour payer, revenir et choisir <b>Inscrire</b>.</li>
        <li><b>Une moyenne :</b> cliquez sur le montant moyen d'un élément prévu pour voir les montants d'où elle vient, avec leurs dates.</li>
              <li><b>Les paiements de carte</b> sont à la fois des virements et des factures : ils portent les deux étiquettes, dans la couleur des factures, et <b>Payer cette facture ↗</b> ouvre le site de la carte, peu importe comment le paiement a été prévu (par les détails de la carte ou comme virement, aussi depuis un autre environnement).</li>
              <li><b>Un virement avec un autre environnement</b> se prévoit aussi depuis le registre : ouvrez l'opération et choisissez <b>Planifier…</b>.</li>
      </ul>
      <p>Couleurs et symboles : l'argent qui entre est vert <b>+</b>, l'argent qui sort est orange <b>−</b>, les déplacements entre
      vos propres comptes sont bleus <b>⇄</b>.</p>` },
    budget: { title: "Le budget", body: `
      <p>Deux styles; changez avec les boutons en haut de la page Budget :</p>
      <ul>
        <li><b>Par catégorie :</b> chaque catégorie du budget reçoit un montant mensuel. Laissez-en une à 0 et elle prévoit ce que
          votre calendrier contient pour elle ce mois-là. Les dépenses s'affichent sur chaque ligne au fur et à mesure.</li>
        <li><b>Par éléments prévus :</b> pour ceux qui ne suivent pas de catégories. Chaque facture, dépôt et transfert du
          calendrier est une ligne : ce qui est prévu ce mois-ci et ce qui a été inscrit.</li>
              <li><b>Les barres :</b> le trait dans chaque barre marque où l'on en est dans le mois. Une barre en avance indique
          <i>en avance sur le rythme</i> (on dépense plus vite que le mois n'avance); au-delà du budget, la barre est rayée et Restant devient négatif.</li>
        <li><b>Hors budget :</b> les dépenses du mois dans des catégories sans ligne de budget s'affichent en un seul montant sous les totaux. Ouvrez-le pour voir ces catégories et les comptes d'où l'argent est sorti; un compte ouvre son registre pour ce mois. Rien n'est ajouté au budget à votre place.</li>
      </ul>
      <p>Les paiements de prêt comptent en entier (capital, intérêts et entiercement ensemble). Les talons de paie comptent à leur
      salaire net. Quelque chose inscrit d'avance avec la date du mois prochain compte le mois prochain; le budget le signale.</p>` },
    reports: { title: "Rapports", body: `
      <ul>
        <li><b>Où va / d'où vient l'argent :</b> totaux par catégorie pour une période. Cliquez-en une pour voir ses écritures.</li>
        <li><b>Revenus et dépenses :</b> mois par mois pour la dernière année.</li>
        <li><b>Valeur nette dans le temps :</b> tout ce que vous avez moins tout ce que vous devez, mois par mois.</li>
        <li><b>Prévisions :</b> le solde de chaque compte jour par jour à partir de celui d'aujourd'hui, avec les écritures déjà inscrites pour des dates à venir et votre calendrier, chacune à sa date. Cochez des
          comptes pour les tracer; cliquez un élément prévu pour marquer son jour.</li>
        <li><b>Impôts :</b> voir <a href="#/help/taxes">le rapport fiscal de fin d'année</a>.</li>
              <li><b>Distinguer lignes et parts sans couleur :</b> chaque ligne des prévisions a son propre pointillé et un
          numéro au bout, que la liste sous le graphique nomme (Total en dernier); les parts d'un graphique circulaire portent les numéros de la liste à côté.</li>
      </ul>
      <p>Les comptes partagés avec cet environnement sont inclus.</p>` },
    taxes: { title: "Le rapport fiscal de fin d'année", body: `
      <p>Rapports → <b>Impôts</b> rassemble tout ce qui est dans les catégories marquées <b>Lié aux impôts</b> (à définir sous
      Catégories) pour une année civile, chaque écriture listée : revenus, puis déductions et dépenses. Téléchargez-le comme tableur
      ou imprimez-le (ou enregistrez-le en PDF) pour votre préparateur.</p>
      <ul>
        <li><b>Paie :</b> avec des talons inscrits, le brut vs le net de chaque employeur et chaque impôt et retenue.
          Pas de W-2 à saisir : comparez ces totaux avec le W-2 que votre employeur envoie.</li>
        <li><b>Comptes d'épargne-santé (HSA) :</b> marquez un compte comme HSA dans ses détails et indiquez qui y verse de l'argent.
          Le rapport additionne vos cotisations après impôts (déductibles) et avant impôts (employeur ou paie, sur votre W-2) dans
          <i>tous</i> vos HSA, les compare au plafond annuel que vous entrez et liste les retraits. Vos propres cotisations faites
          du 1er janvier au 15 avril peuvent compter pour l'année précédente.</li>
        <li><b>Autres devises :</b> le rapport reste dans la devise principale; les comptes dans d'autres devises sont listés pour
          que vous ajoutiez ces montants aux taux de change officiels.</li>
      </ul>
      <p>C'est un sommaire à comparer à vos formulaires fiscaux, pas un conseil fiscal.</p>` },
    promos: { title: "Outils : le suivi des soldes promotionnels", body: `
      <p><b>Outils</b> regroupe des outils autonomes qu'on prend de temps en temps, à part du quotidien (Comptes, Factures et
      dépôts, Budget, Rapports). Chacun répond à une question avec des chiffres déjà dans MoneyThistle. Le premier est le
      <b>suivi des soldes promotionnels</b> : combien payer chaque mois pour que chaque solde promotionnel sur vos cartes (un
      achat à 0 % jusqu'à une date, par exemple) soit soldé avant la fin de sa promotion.</p>
      <p>Cet outil est fait pour être consulté régulièrement, chaque fois que vous prévoyez un paiement. Mettez chaque solde à jour quand il change, et payez le montant qu'il affiche à ce moment-là. Il est conçu pour les promotions habituelles à 0 % sur les cartes, courtes et comptées en mois. Pour un long remboursement à montant fixe, un compte de prêt à 0 % vous servira mieux, car son versement reste le même chaque mois.</p>
      <p>Chaque outil a son onglet. Dans Outils, Rapports et Réglages, l'<b>☆</b> à côté d'un onglet en fait l'onglet par défaut
      de la page : un nouvel onglet du navigateur ouvre la page là (sur son premier onglet si rien n'a d'étoile). Dans un onglet
      déjà ouvert, elle rouvre où vous l'avez laissée. Cliquez de nouveau sur l'étoile pour la retirer.</p>
      <ul>
        <li><b>Ce que vous tapez :</b> le nom de chaque promotion, son solde actuel et sa date de fin, sous le compte où elle
          se trouve : une carte dans MoneyThistle, ou simplement un nom que vous tapez. Gardez chaque solde à jour à la main,
          comme la valeur d'un bien ; la date à côté indique sa dernière mise à jour, pour qu'un vieux chiffre se voie. Enregistrer
          le solde met cette date à aujourd'hui, même quand le montant est le même qu'avant ; changer le reste, non. Les soldes sont des valeurs, sans signe.</li>
        <li><b>La date de fin :</b> elle ne peut pas être une date passée. Une date à plus de 12 mois est enregistrée une fois que vous la confirmez (le formulaire indique la date et les mois restants).</li>
        <li><b>Le calcul du paiement :</b> les mois restants sont les jours restants jusqu'à la date de fin divisés par 30,
          arrondis vers le bas ; le paiement mensuel est le solde actuel divisé par ces mois (arrondi au cent supérieur).
          Arrondir vers le bas solde le montant environ un mois plus tôt : une promotion de 12 mois se paie en 11 mois. Le
          paiement est recalculé à partir du solde actuel à chaque affichage, donc prendre du retard l'augmente : le même
          solde un mois plus tard est divisé par moins de mois.</li>
        <li><b>Moins d'un mois restant</b> (ou la date de fin déjà passée) : le paiement est tout le solde restant, et la
          promotion le dit clairement : payez-le maintenant, avant que les intérêts ne s'appliquent. Une promotion n'est jamais à
          zéro : enregistrer un solde de zéro la retire, une fois que vous confirmez.</li>
        <li><b>Les totaux :</b> le total promo de chaque compte (ce que ses promotions demandent chaque mois) et, en haut, le
          total de tous les comptes : tout le paiement promotionnel du mois en un chiffre. Les comptes dans d'autres devises
          comptent à leur taux approximatif (marqué ≈), comme partout ailleurs.</li>
        <li><b>Le montant hors promo probable :</b> pour une carte dans MoneyThistle avec un relevé inscrit, le suivi lit le
          dernier solde de relevé de cette carte et en retire les soldes promo de la carte. Le reste est probablement la part
          qui portera des intérêts tout de suite si elle n'est pas payée en entier : probable, car calculé à partir de chiffres
          que vous avez tapés. Le <b>paiement suggéré</b> pour la carte est le total promo plus ce montant hors promo probable.
          Sans relevé inscrit, ni l'un ni l'autre ne s'affiche.</li>
      </ul>
      <p><b>Le paiement est un minimum.</b> Le paiement de chaque promotion est le moins à envisager pour elle. Ce que vous payez
      à la carte est le total promo plus tout solde hors promo dû ce mois-ci. Ne payer que la partie hors promo un mois évite
      les intérêts sur celle-ci, mais saute un mois de progrès sur les promotions, dont les paiements grossissent ensuite pour
      respecter quand même l'échéance.</p>
      <p><b>Un exemple.</b> Certains émetteurs de cartes donnent automatiquement aux gros achats une période de remboursement
      fixe, alors que les petits achats sur la même carte doivent être payés le mois même pour éviter les intérêts. Le vrai
      paiement du mois est donc le total calculé des promotions plus le montant entier des petits achats de ce mois.</p>
      <p>Le suivi ne garde que ses propres notes. Il ne cherche rien, ne modélise aucun intérêt (les conditions d'intérêt sont à
      vérifier par vous) et ne change jamais un compte, une écriture ou un élément prévu, même quand le relevé d'une carte est
      lu ou qu'une promotion est retirée. Ses notes sont gardées avec l'environnement et ses sauvegardes.</p>` },
    loancalc: { title: "Outils : la calculatrice de prêt", body: `
      <p>La <b>Calculatrice de prêt</b> des Outils calcule un prêt que vous n'avez pas encore, avant d'en faire la demande :
      essayez un prêt plus long ou plus court, ou un autre taux, et voyez ce que cela change au versement. Rien n'est enregistré.</p>
      <ul>
        <li><b>Je connais le prix :</b> tapez le prix ou le montant du prêt (et tout acompte ou reprise) pour voir chaque versement.</li>
        <li><b>Je connais le versement que je peux me permettre :</b> tapez le versement pour voir le prix qu'il permet de payer.</li>
        <li>Avec le taux, les années et la fréquence des versements, elle montre chaque versement, leur nombre, le montant du prêt,
          le prix, les intérêts sur la durée du prêt, le total des versements et la <b>date de remboursement final</b>. Ouvrez le
          <b>Calendrier des versements</b> pour voir chaque versement : sa date, le capital, les intérêts et le solde restant.</li>
        <li>Le dernier versement prend ce que l'arrondi au cent a laissé, donc le prêt se termine à temps. Quand il est différent,
          <b>Détail</b> l'indique : tant de versements d'un montant et 1 versement d'un autre. Si le versement ne couvre pas les
          intérêts, elle dit que le prêt ne serait jamais remboursé. Elle va jusqu'à 1200 versements.</li>
        <li><b>Date du premier versement</b> (facultative) : le calendrier et la date de remboursement final partent de là. Laissée vide,
          le premier versement est aujourd'hui; le montant du versement est le même dans les deux cas.</li>
        <li>Tapez le taux avec un point ou une virgule (5.5 ou 5,5); inscrivez 0 pour un prêt sans intérêt. Un taux laissé vide n'est
          pas pris pour 0 %. Quand l'acompte couvre tout le prix, elle le dit : il n'y a pas de prêt à calculer.</li>
        <li>C'est une estimation : taxes de vente, frais et assurances ne sont pas inclus, et les prêteurs arrondissent un peu différemment.</li>
        <li>Vous avez pris le prêt? <b>Créer ce prêt…</b> crée le nouveau compte de prêt avec ces conditions déjà remplies.</li>
      </ul>
      <p>Le lien <b>Calculatrice de prêt</b> sous la liste des comptes de la page Comptes l'ouvre aussi.</p>` },
    extrapay: { title: "Outils : l'explorateur de paiements supplémentaires", body: `
      <p>L'<b>Explorateur de paiements supplémentaires</b> des Outils montre ce que payer plus changerait à un prêt que vous avez :
      quand il serait remboursé et combien d'intérêts il coûterait, à côté de la situation actuelle. Rien n'est enregistré, et
      rien ne change sur le prêt.</p>
      <ul>
        <li><b>Pour y arriver :</b> ouvrez-le dans Outils et choisissez le prêt, ou choisissez <b>Et si…</b> sur la page du prêt.
          <b>Retour au prêt</b> vous ramène au prêt d'où vous venez; ouvert depuis Outils, <b>Aller au prêt</b> ouvre celui choisi.</li>
        <li><b>Supplément sur le capital, une fois :</b> va avec le premier paiement à sa date ou après.</li>
        <li><b>Supplément sur le capital à chaque paiement :</b> le même montant ajouté chaque fois que vous payez.</li>
        <li><b>Supplément sur le capital, répété :</b> un montant qui revient chaque mois, tous les trois mois, tous les 6 mois ou
          chaque année à partir de la date donnée, comme une prime annuelle. Chacun va avec le premier paiement à sa date ou après.
          Une date de début déjà passée compte à partir du prochain paiement, puisque les précédents n'ont jamais été payés.</li>
        <li>Remplissez-en plusieurs et ils comptent tous ensemble.</li>
        <li><b>À quelle fréquence vous payez</b> et <b>Chaque paiement :</b> essayez deux fois par mois, aux deux semaines, ou un autre montant.
          Un paiement mensuel est divisé en deux moitiés pour que chaque échéance soit quand même payée en entier : une moitié avant l'échéance, l'autre à l'échéance.
          S'il ne reste pas assez de temps pour la première moitié, votre prochain paiement reste entier et les moitiés commencent après. En payant au moins autant
          que maintenant, le prêt ne finit jamais plus tard qu'il ne finirait aujourd'hui.</li>
        <li>La réponse montre la date de remboursement, les paiements restants et les intérêts, maintenant et avec vos
          changements, et combien de mois plus tôt. Ouvrez <b>Calendrier des versements</b> pour voir chaque paiement.</li>
      </ul>
      <p>Seuls le capital et les intérêts comptent, pas l'entiercement. Les prêteurs varient : demandez au vôtre avant de changer votre façon de payer.</p>` },
    refinance: { title: "Outils : le seuil de rentabilité d'un refinancement", body: `
      <p>Le <b>Seuil de rentabilité d'un refinancement</b> des Outils vous aide à décider si refinancer un prêt que vous avez vaut la
      peine. Rien n'est enregistré, et le prêt n'est pas changé.</p>
      <ul>
        <li>Choisissez le prêt, puis tapez le nouveau taux d'intérêt, le nombre de paiements (au départ, ceux qu'il vous reste) et
          les frais de clôture.</li>
        <li>Il met côte à côte votre prêt tel quel et le refinancement : le paiement, les paiements restants, la date de remboursement final,
          le paiement final, les intérêts et le total encore à payer, et ce que vous économiseriez. Dans chaque ligne, ✓ marque le meilleur et ✗ le pire.</li>
        <li><b>Frais de clôture :</b> dès que vous en tapez, deux autres colonnes apparaissent. L'une inclut les frais dans le nouveau prêt : vous ne payez rien
          comptant et vous les remboursez avec intérêts. L'autre met le même argent sur le capital du prêt que vous avez, en paiement supplémentaire. Sous les
          chiffres, l'outil dit si c'est votre capital ou le refinancement payé comptant qui l'emporte, et de combien.</li>
        <li><b>Seuil de rentabilité :</b> le premier paiement où les paiements plus bas compensent les frais de clôture, payés comptant. Si le nouveau paiement n'est pas
          plus bas, si le nouveau prêt finit avant, ou si le refinancement vous coûte plus au total, il dit que le refinancement n'est jamais rentabilisé.</li>
        <li><b>Total et économie :</b> le total du refinancement payé comptant comprend les frais de clôture, et ce qu'il économise est les intérêts économisés moins ces frais.
          Les économies sont toujours mesurées par rapport à garder votre prêt actuel tel quel, sans paiement supplémentaire.</li>
        <li><b>Un nombre de paiements différent :</b> un prêt plus long peut baisser le paiement et coûter quand même plus en tout; l'outil montre donc ce que chaque prêt coûte sur toute sa durée.</li>
        <li><b>Aller au prêt</b> ouvre le prêt choisi.</li>
        <li>Ce que vous tapez ici, dans la Calculatrice de prêt et dans l'Explorateur de paiements supplémentaires reste tant que cet onglet du navigateur
          est ouvert : vous pouvez aller voir un compte et y revenir. Fermer l'onglet ou se déconnecter l'efface.</li>
      </ul>
      <p>Seuls le capital et les intérêts comptent, pas l'entiercement, et les prêteurs arrondissent un peu différemment.</p>` },
    import: { title: "Importer de votre banque", body: `
      <p>Dans le registre d'un compte, choisissez <b>Importer un fichier</b> et un fichier téléchargé du site de votre banque :
      <b>OFX, QFX ou QBO</b> (le mieux : ils portent les identifiants de la banque), <b>CSV</b> (un tableur avec des colonnes Date
      et Montant, ou Débit/Crédit) ou <b>QIF</b>.</p>
      <p>Avant que rien soit ajouté, vous voyez une révision : les écritures qui correspondent à une que vous avez déjà (même
      montant à quelques jours près) sont associées au lieu d'être ajoutées deux fois; une ligne identique à une écriture déjà
      dans le registre est sautée, une par écriture; vous décidez du reste. Deux lignes identiques dans le fichier sont ajoutées
      toutes les deux, signalées pour vérification. Importer deux fois le même fichier n'ajoute rien.</p>
      <p>Les en-têtes CSV en anglais, français, espagnol et portugais sont reconnus. Quand ils ne disent pas quelle colonne est
      laquelle, vous choisissez les colonnes vous-même (une colonne par champ), et MoneyThistle peut retenir votre choix pour les
      fichiers ayant les mêmes en-têtes. Une écriture QIF ventilée entre catégories arrive comme une seule écriture ventilée.</p>
      <p>Pour tout CSV, la révision offre <b>Vérifier les colonnes…</b> : le même écran des colonnes, rempli avec les colonnes en usage (reconnues d'après les en-têtes ou mémorisées). Changez une colonne puis <b>Continuer</b> pour revoir la révision avec elle; <b>Annuler</b> revient à la révision telle qu'elle était.</p>
      <p>Les dates comme 05/12/2026 sont lues de la même façon pour tout le fichier : jour d'abord quand une de ses dates ne peut être
      que jour d'abord (13/12/2026), sinon d'après la langue de ses en-têtes (des en-têtes en français, espagnol ou portugais veulent dire
      jour d'abord), puis votre réglage Style de date, puis la langue de l'application. La révision dit comment elles ont été lues, avec
      une de ses dates en exemple. Changez-le dans <b>Vérifier les colonnes…</b> (mémorisé avec les colonnes), ou directement dans la
      révision pour un fichier QIF.</p>
      <p>Les lignes d'un CSV qui ne sont pas des opérations, comme les en-têtes répétés en cours de fichier ou une ligne Total à la fin,
      sont laissées de côté et listées sous <b>lignes ignorées</b> dans la révision, chacune avec son numéro de ligne, la raison et son
      texte. Un signe moins après le nombre (59.99-) ou des parenthèses veulent dire de l'argent qui sort. Un CSV exporté de MoneyThistle
      revient avec ses marques de compensation et de rapprochement, et ses opérations réparties restent réparties.</p>
      <p>Si le registre change entre la révision et <b>Importer celles-ci</b> (une opération qu'elle associerait est supprimée, par
      exemple), rien n'est importé et la révision s'ouvre à nouveau telle que les choses sont maintenant.</p>` },
    "move-in": { title: "Emménager depuis un autre programme", body: `
      <p>Paramètres → <b>Tout importer d'un autre programme…</b> importe chaque compte et son historique d'un coup.</p>
      <ul>
        <li><b>Microsoft Money :</b> Fichier → Exporter, une fois par compte (Loose QIF convient). Choisissez tous les fichiers
          ensemble; chaque compte prend son vrai nom de son solde d'ouverture, et les transferts entre eux se jumellent.</li>
        <li><b>Quicken, Moneydance, KMyMoney, HomeBank, Money Manager Ex, Banktivity :</b> exportez tout dans un fichier QIF.</li>
        <li><b>YNAB, GnuCash, Actual Budget, Mint, Firefly III :</b> leur exportation CSV de toutes les opérations. Tout autre CSV
          fonctionne s'il a des colonnes Compte, Date, Bénéficiaire, Catégorie et Montant.</li>
      </ul>
      <p>Vous voyez d'abord ce que contient le fichier : chaque compte avec ses écritures, dates et solde, et les catégories qu'il
      ajouterait. Pour chaque compte, choisissez un nouveau compte, un que vous avez déjà, ou le laisser de côté. Rien ne change
      avant <b>L'importer</b>.</p>
      <p>Ce qui vient : comptes, soldes d'ouverture, catégories, bénéficiaires et chaque opération avec ses ventilations, transferts
      et marques de compensation. Ce qui ne vient pas : factures prévues, budgets et placements détenus. Les écritures déjà dans un
      compte choisi ne sont pas ajoutées deux fois. Faites une sauvegarde d'abord; le téléchargement bancaire d'un seul compte
      passe toujours par <a href="#/help/import">Importer un fichier</a>.</p>
      <p>Les fichiers enregistrés en UTF-16 (le « Texte Unicode » d'Excel) sont lus aussi. Une opération répartie dont un montant de
      répartition est illisible arrive entière, sans sa répartition, et l'aperçu comme le résultat disent combien.</p>
      <p>Pour refaire votre calendrier, ouvrez un registre et cliquez sur une facture, une paie ou un virement qui revient, puis
      <b>Planifier…</b>. Un nouvel élément prévu est rempli à partir de cette opération : le bénéficiaire, le compte, la catégorie et
      le montant, ainsi que la fréquence et la prochaine date d'après les autres opérations du même bénéficiaire dans ce compte
      (un montant qui change est mis en variable, à sa moyenne). Vérifiez et enregistrez.</p>
      <p>Un prêt ou une hypothèque arrive comme simple compte de prêt, sans son taux ni son paiement. Ouvrez-le et choisissez
      <b>Configurer les détails du prêt…</b> : ils sont remplis d'après ses paiements (vérifiez-les avec un relevé), puis il a son
      échéancier, sa date de remboursement et <b>Et si…</b>. Son registre et son solde restent tels quels.</p>` },
    history: { title: "Historique des changements et annulation", body: `
      <p>MoneyThistle note chaque écriture, élément prévu, compte, catégorie et montant de budget ajouté, modifié ou supprimé : qui
      l'a fait, quand, dans quel environnement, et comment c'était avant et après. C'est gardé un an et fait partie de chaque sauvegarde.</p>
      <ul>
        <li><b>Tout :</b> Personnes → <b>Historique des changements</b> (ou Paramètres → Vos données). Filtrez par environnement ou
          personne, ou cherchez.</li>
        <li><b>Une écriture :</b> cliquez-la dans le registre, puis <b>Historique</b>.</li>
        <li><b>Annuler :</b> les changements aux écritures et éléments prévus peuvent être annulés par toute personne qui peut
          modifier cet environnement : une écriture ajoutée disparaît, une modifiée redevient comme avant, une supprimée revient (un
          transfert avec ses deux côtés). Si elle a été modifiée de nouveau ensuite, annulez d'abord le changement le plus récent.
          Pour le reste, restaurez une sauvegarde.</li>
      </ul>` },
    allenvs: { title: "Voir plusieurs environnements ensemble", body: `
      <p>Le bouton en haut de la page choisit ce qui est affiché : un environnement (tous ses comptes), un compte partagé
      avec vous, ou une <b>vue</b>, plusieurs d'entre eux ensemble. Accueil, Comptes, Factures et dépôts, Budget, Rapports, Fichiers et le
      suivi montrent ce qui est affiché, et la recherche ne porte que là-dessus.</p>
      <ul>
        <li><b>Tout</b> regroupe chaque environnement et compte partagé que vous avez, y compris ceux ajoutés plus tard. Il ne se modifie pas.</li>
        <li><b>+ Nouvelle vue :</b> tapez un nom et appuyez sur Entrée. Elle commence avec ce qui est affiché et devient le choix. Tant
          qu'une vue est choisie, les cases à côté des environnements et des comptes partagés la modifient tout de suite. Une vue en garde toujours au moins un.</li>
        <li><b>Renommer, supprimer ou réordonner</b> une vue : clic droit dessus, ou appui prolongé sur un téléphone. Réordonner montre ▲ ▼ et
          des poignées à glisser; <b>Terminé</b> garde le nouvel ordre.</li>
        <li><b>Votre propre ordre :</b> clic droit sur un environnement ou un compte partagé (ou appui prolongé) pour les réordonner de la même façon.
          Chacun ne bouge que dans son groupe : vos environnements restent avant ceux partagés avec vous.</li>
        <li><b>★ Favori :</b> mettez une étoile à une vue, un environnement ou un compte partagé; un nouvel onglet du navigateur
          s'ouvre dessus (sans étoile, sur votre dernier choix). Un seul à la fois; celui qui a l'étoile passe en premier dans son
          groupe. Chaque onglet du navigateur garde son propre choix : le changer dans l'un ne change pas l'autre.</li>
        <li>Tout s'additionne dans ce qui est affiché; chaque élément indique son environnement, et les totaux en devises différentes
          montrent chacun le sien. Un compte partagé entre deux environnements affichés compte une fois.</li>
        <li>Ouvrir quelque chose d'un autre environnement ne change pas ce qui est affiché. Un nouveau compte, avec plusieurs environnements affichés, vous demande
          dans lequel il va, sans rien choisir d'avance. Une facture, un dépôt ou un transfert va là où est son compte : celui qui
          paie ou, pour un dépôt, celui qui le reçoit.</li>
        <li>Un transfert entre deux environnements montre ses deux comptes dans l'un comme dans l'autre. Pour le modifier ou le
          supprimer, affichez les deux (Tout contient tout) et ayez le droit de modifier les deux.</li>
        <li>Le budget combiné est pour consulter : les lignes de même catégorie s'additionnent. Les montants du budget se fixent dans
          chaque environnement.</li>
      </ul>` },
    signin: { title: "Connexion et mots de passe oubliés", body: `
      <p>Chaque personne a sa propre connexion. Changez votre nom, courriel ou mot de passe sous <b>Personnes → Votre connexion</b>.</p>
      <ul>
        <li><b>Choisir un mot de passe :</b> au moins 12 caractères, et pas un des mots de passe très courants dont MoneyThistle garde une liste (la vérification se fait sur cet ordinateur; rien n'est envoyé ailleurs). Aucun symbole ni chiffre n'est exigé, sauf si un administrateur le demande : quelques mots sans lien entre eux font un bon mot de passe. Un mot de passe choisi avant ces règles continue de fonctionner; elles s'appliquent la prochaine fois qu'il est changé.</li>
        <li><b>Ce qu'un mot de passe ne peut pas contenir :</b> 4 touches voisines ou plus d'une même rangée du clavier (comme qwer, asdf ou 7890, dans un sens ou dans l'autre, sur les dispositions de clavier courantes), le même caractère 3 fois de suite ou plus (comme aaa), ou 4 lettres ou chiffres qui se suivent ou plus (comme abcd ou 9876). Ces règles s'appliquent toujours. Un administrateur peut aussi fixer la longueur minimale (jamais moins de 8) et exiger un symbole, un chiffre, une majuscule ou une minuscule, dans <b>Paramètres → Personnes et accès → Règles des mots de passe</b>; ces options sont désactivées au départ. Quand un mot de passe est refusé, le message dit quelle règle il ne respecte pas.</li>
        <li><b>Rester connecté sur cet appareil :</b> coché à la connexion, vous restez connecté 30 jours, même après un redémarrage
          de l'ordinateur. Décoché (mieux sur les appareils partagés), vous êtes déconnecté quand le navigateur se ferme, ou après
          une heure sans utilisation. <b>Se déconnecter</b> y met fin tout de suite.</li>
        <li><b>Mot de passe oublié?</b> Sur la page de connexion, choisissez <i>Mot de passe oublié?</i>. Si votre connexion a une
          adresse courriel et qu'un administrateur a configuré le courriel (Paramètres → Notifications), MoneyThistle vous envoie un
          lien pour en choisir un nouveau. Le lien fonctionne une fois, pendant 30 minutes, depuis votre réseau domestique ou Tailscale.</li>
        <li><b>Pas de courriel?</b> Tout administrateur peut vous définir un nouveau mot de passe sous Personnes.</li>
        <li><b>Le seul administrateur, bloqué dehors :</b> sur l'ordinateur ou le serveur où MoneyThistle tourne, lancez
          <code>python main.py --reset-password VOTRE-NOM-D-UTILISATEUR</code> dans son dossier (avec Docker :
          <code>docker exec -it moneythistle python main.py --reset-password VOTRE-NOM-D-UTILISATEUR</code>).
          <code>--list-users</code> affiche les noms d'utilisateur.</li>
      </ul>
      <p>Chaque fois qu'un mot de passe change, chaque appareil qui l'utilise est déconnecté, et la personne reçoit un courriel à ce sujet (si elle a une adresse).</p>` },
    quick: { title: "Ajout rapide sur votre téléphone", body: `
      <p>Sur un téléphone, le bouton rond <b>+</b> (ou l'adresse <code>#/quick</code>) ouvre un écran fait pour un pouce :
      choisissez argent qui sort, argent qui entre ou un déplacement, tapez le montant, le bénéficiaire et le compte, et
      enregistrez. Ce qui est dû aujourd'hui peut aussi être inscrit de là.</p>
      <p>Ajoutez MoneyThistle à l'écran d'accueil de votre téléphone (dans le menu de partage ou du navigateur : <i>Ajouter à
      l'écran d'accueil</i>) et il s'ouvre comme une appli. Le téléphone doit pouvoir joindre MoneyThistle : sur votre réseau
      domestique, ou par Tailscale.</p>` },
    people: { title: "Personnes, environnements et partage", body: `
      <ul>
        <li><b>Personnes :</b> chacun se connecte avec son propre nom d'utilisateur et mot de passe. Les administrateurs ajoutent
          des connexions et réinitialisent les mots de passe.</li>
        <li><b>Courriel de bienvenue :</b> avec le courriel configuré (Paramètres › Notifications), ajouter quelqu'un peut lui envoyer une bienvenue :
          qui l'a ajouté, son nom d'utilisateur, les adresses pour ouvrir MoneyThistle, ce qu'il ou elle peut voir, et un lien pour choisir
          son propre mot de passe (il fonctionne une fois, pendant 3 jours). <b>Envoyer une bienvenue</b> dans la liste la renvoie.</li>
        <li><b>Une carte payée depuis un autre environnement :</b> dans les détails d'une carte, <b>Payer à partir de</b> liste aussi
          les comptes des autres environnements qui vous appartiennent. Le paiement est gardé là où l'argent sort (par exemple le compte
          chèques de Household), connecté tout seul, et s'affiche aussi dans Factures et dépôts et l'Accueil de la carte.</li>
        <li><b>Environnements</b> : des ensembles de comptes distincts (Personnel, Entreprise, Beaux-parents…). Seuls les membres en
          voient un. Les propriétaires ajoutent des membres comme propriétaire, rédacteur (peut modifier) ou lecteur (consulte
          seulement). Changez en haut à droite : les vôtres d'abord, et celui d'une autre personne dit à qui il est, comme
          « Personal (de Mike) ».</li>
        <li><b>Comptes partagés :</b> afficher un compte aussi dans un autre environnement (votre compte chèques dans
          l'environnement de votre conjoint) : un registre, un solde, vus des deux côtés, avec ses factures et dépôts au choix.</li>
        <li><b>Connexions</b> : elles permettent de déplacer de l'argent entre environnements; un transfert vers le compte connecté
          remplit l'autre côté. Entre deux environnements dont vous êtes propriétaire, aucune connexion n'est nécessaire : affichez les deux.</li>
        <li><b>Déplacer des comptes :</b> pour donner un nouveau domicile à des comptes (par exemple de votre environnement Personnel
          vers un environnement du ménage que vous possédez tous les deux), ouvrez le compte, choisissez <b>Détails du compte →
          Déplacer vers un autre environnement…</b>, cochez chaque compte à déplacer ensemble et vérifiez ce qui se passera avant.
          Tout suit : opérations, éléments prévus, catégories et bénéficiaires. Les transferts vers des comptes qui restent
          deviennent des transferts entre environnements. Un prêt et son compte de séquestre se déplacent ensemble; pour déplacer l'un
          sans l'autre, cochez <b>Retirer le lien de séquestre</b> (le prêt n'a alors plus de compte de séquestre jusqu'à ce que vous en
          choisissiez un). Une sauvegarde est faite d'abord.</li>
      </ul>` },
    backups: { title: "Sauvegardes", body: `
      <p>MoneyThistle sauvegarde tout seul : après des changements, et selon un horaire. Chaque sauvegarde contient tout : tous les
      environnements et toutes les connexions.</p>
      <ul>
        <li><b>Où :</b> un dossier, et Nextcloud ou tout serveur WebDAV (utilisez un <i>mot de passe d'application</i> Nextcloud).
          Le dossier de sauvegarde là-bas est créé s'il n'existe pas.</li>
        <li><b>Vérifiée :</b> après chaque envoi, la copie est téléchargée de nouveau et comparée; une mauvaise copie est supprimée.
          <b>Vérifier</b> contrôle n'importe quelle sauvegarde sur demande.</li>
        <li><b>Chiffrement :</b> avec un mot de passe de sauvegarde, les sauvegardes ne peuvent pas être lues sans lui. Gardez ce mot
          de passe en sûreté : <b>un mot de passe perdu ne peut pas être récupéré</b>, ni ses sauvegardes.</li>
        <li><b>Jusqu'où :</b> les quelques dernières sauvegardes après changements, plus la dernière sauvegarde de chacun des 7
          derniers jours, 4 dernières semaines et 12 derniers mois. Une journée chargée ne peut pas faire disparaître la sauvegarde
          d'hier, donc une erreur trouvée plus tard peut encore être annulée. Les copies <b>Sauvegarder maintenant</b> sont gardées
          jusqu'à ce que vous les supprimiez. La liste indique pourquoi chacune est gardée.</li>
        <li><b>Restaurez</b> n'importe quelle sauvegarde depuis la page Sauvegardes. Tout revient comme c'était à ce moment (une copie
          de sécurité de maintenant est faite d'abord). Avant que quoi que ce soit soit remplacé, chaque fichier de la sauvegarde est ouvert et vérifié : une sauvegarde endommagée est refusée et ne change rien. Pour une écriture ou un élément prévu modifié par erreur,
          <b>Historique des changements → Annuler</b> est plus rapide et laisse tout le reste tel quel.</li>
      </ul>` },
    startover: { title: "Repartir d'une sauvegarde (nouvel ordinateur ou serveur)", body: `
      <p>L'ordinateur est mort, a été volé, ou vous déplacez MoneyThistle vers un serveur. Il vous faut seulement une sauvegarde :
      une sur Nextcloud, ou un fichier de sauvegarde (<code>money-…zip</code>, ou <code>.zip.enc</code> s'il est chiffré) et, s'il
      est chiffré, <b>son mot de passe de sauvegarde</b>.</p>
      <ol>
        <li><b>Installez MoneyThistle</b> sur le nouvel ordinateur ou serveur, comme la première fois : sur un ordinateur, le
          programme d'installation (ou le dossier MoneyThistle et <b>Start MoneyThistle</b>); sur un serveur, Docker Compose ou le
          script d'installation Unraid. Ne créez pas encore de connexion.</li>
        <li><b>Ouvrez-le dans le navigateur.</b> Une nouvelle installation affiche <i>Configurer MoneyThistle</i>. En dessous,
          ouvrez <b>Vous arrivez d'un autre ordinateur ou serveur? Partir plutôt d'une sauvegarde</b>.</li>
        <li><b>Choisissez la sauvegarde :</b> choisissez le fichier de sauvegarde et tapez son mot de passe, ou entrez l'adresse de
          votre dossier de sauvegarde Nextcloud, le nom d'utilisateur et le mot de passe d'application, choisissez
          <b>Afficher ses sauvegardes</b>, choisissez-en une (la plus récente en premier) et restaurez-la.</li>
        <li><b>Connectez-vous</b> avec votre nom d'utilisateur et mot de passe habituels. Tout est revenu : chaque environnement,
          compte, écriture, reçu, historique des changements et connexion.</li>
        <li><b>Vérifiez les Paramètres et les Sauvegardes.</b> Ils appartiennent à l'ordinateur, pas à la sauvegarde, donc
          configurez-les de nouveau : la connexion Nextcloud si vous avez restauré d'un fichier (depuis Nextcloud, elle est prête),
          les notifications, « Autres appareils » et le démarrage de MoneyThistle. Le mot de passe de sauvegarde tapé est gardé pour
          les nouvelles sauvegardes.</li>
      </ol>
      <ul>
        <li><b>Sur un serveur sans navigateur sous la main :</b> arrêtez MoneyThistle, puis lancez
          <code>python main.py --restore money-….zip.enc</code> dans son dossier (il demande le mot de passe de sauvegarde), et
          redémarrez-le. Cela fonctionne même quand MoneyThistle ne peut plus ouvrir ses propres fichiers : ils sont déplacés dans un dossier nommé damaged-… à côté d'eux (conservés, pas supprimés) et la sauvegarde est mise à leur place.</li>
        <li><b>Déjà en marche et configuré?</b> Un administrateur utilise <b>Sauvegardes → Restaurer à partir d'un fichier…</b> (ou
          <b>Restaurer</b> à côté d'une sauvegarde de la liste). Une copie de sécurité de tout tel quel maintenant est enregistrée d'abord.</li>
        <li><b>Pratiquez une fois :</b> restaurer sur un ordinateur de rechange ou un conteneur de test est la seule preuve sûre que
          vos sauvegardes fonctionnent. <b>Vérifier</b> sur la page Sauvegardes contrôle qu'une sauvegarde s'ouvre sans rien changer.</li>
      </ul>` },
    simple: { title: "Simple ou Tout", body: `
      <p>Chaque personne choisit ce que MoneyThistle lui montre, dans <b>Paramètres → Apparence</b>. Les nouvelles connexions
      commencent en <b>Simple</b>.</p>
      <ul>
        <li><b>Simple</b> montre l'essentiel au quotidien. Les extras sont repliés sous <b>Plus d'options</b> (ou <b>Plus de
          champs</b>), prêts quand vous les voulez : le numéro, la note et l'état d'une écriture; les impôts et retenues détaillés
          d'un talon de paie; les coordonnées bancaires, taux et jours de carte d'un compte; le montant variable, l'inscription
          automatique et le dernier jour du mois d'un élément prévu; l'horaire des sauvegardes et d'autres endroits où les garder.
          Le déplacement de comptes entre environnements est laissé de côté, et la liste d'environnements en haut n'apparaît que
          s'il y en a plus d'un.</li>
        <li><b>Tout</b> ouvre tout.</li>
        <li>Ce que vous ouvrez ou fermez est retenu pour vous, endroit par endroit : ouvrez une fois les impôts d'un talon, et ils
          restent ouverts là.</li>
        <li>Rien de ce qui touche l'exactitude de vos chiffres n'est caché, et une section repliée indique <b>● rempli</b> quand
          quelque chose dedans a une valeur.</li>
      </ul>` },
    notifications: { title: "Notifications", body: `
      <p>Le résumé quotidien rappelle ce qui demande votre attention : les éléments non automatiques bientôt dus ou en retard,
      dans chaque environnement dont vous faites partie et chaque compte partagé avec vous, une seule fois chacun. Les automatiques
      (prélèvements, dépôts directs) n'y sont pas, sauf si vous cochez <i>Les éléments automatiques bientôt dus aussi</i> : ils se font tout seuls.</p>
      <p>Paramètres → Notifications envoie un résumé quotidien (ce qui est dû, ce qui a été inscrit automatiquement, les problèmes
      de sauvegarde) par courriel, Pushover, ntfy ou Gotify. Chaque personne configure le sien; le courriel peut utiliser les
      paramètres partagés qu'un administrateur a entrés, ou les siens.</p>
      <p><b>E-mail : pourquoi un mot de passe d'application.</b> Dans les réglages E-mail (SMTP), la case <i>App Password</i> se remplit
      de préférence avec un mot de passe d'application : un mot de passe distinct que votre fournisseur de messagerie crée pour un seul
      programme (Gmail, Outlook, iCloud et Yahoo en proposent tous dans les réglages de sécurité du compte). Il ne sert qu'à envoyer du
      courrier, il se retire seul sans changer votre vrai mot de passe, et il fonctionne quand votre compte utilise la connexion en deux
      étapes, qui refuserait votre mot de passe habituel. Une fois enregistré, il n'est plus affiché : laissez la case vide pour le garder.</p>
      <p><b>Pushover pour la famille :</b> un administrateur peut partager son Pushover : chaque téléphone de la famille est ajouté comme appareil
      du compte Pushover de l'administrateur, et les autres choisissent <i>Utiliser le Pushover partagé par un administrateur</i> puis leur
      appareil (<b>Trouver les appareils</b> les liste). Ils n'ont pas besoin de leur propre compte Pushover; leur propre réglage fonctionne aussi.
      Les nouvelles d'un environnement partagé vont à ses membres qui les ont activées; celles de l'environnement personnel de quelqu'un, à lui seul.</p>
      <p>Cochez plus d'un appareil (un téléphone et une tablette, par exemple) pour recevoir le résumé sur chacun. Si <b>Trouver les appareils</b> n'obtient pas la liste, la raison s'affiche à côté du bouton (souvent un jeton ou une clé mal tapés).</p>
      <p><b>Logo des notifications (facultatif).</b> Les messages de test et le résumé quotidien portent le logo de MoneyThistle en image jointe sur Pushover et ntfy
      (l'image voyage avec le message; aucune adresse n'est jamais envoyée). L'icône à côté des messages dans Pushover et Gotify est une image d'application qu'on règle une fois de leur côté : <a href="/brand/logo-128.png" download="moneythistle-logo.png">téléchargez le logo</a>,
      puis sur pushover.net ouvrez votre application (Your Applications), modifiez-la et téléversez l'image; sur votre serveur Gotify, ouvrez Apps et
      réglez l'image de l'application. Rien d'autre n'est nécessaire, et la lettre que Pushover montre autrement convient tout aussi bien.</p>` },
    startstop: { title: "Démarrer et arrêter MoneyThistle", body: `
      <p>MoneyThistle est un petit serveur; votre navigateur ne fait que l'afficher. <b>Fermer l'onglet du navigateur ne l'arrête
      pas</b>, car des téléphones et d'autres ordinateurs peuvent l'utiliser. Sur un ordinateur (pas Docker), un administrateur
      choisit dans <b>Paramètres → Cet ordinateur</b> :</p>
      <ul>
        <li><b>Menu Démarrer :</b> MoneyThistle s'y met lui-même la première fois qu'il démarre : <b>MoneyThistle</b> l'ouvre dans le
          navigateur, en le démarrant d'abord s'il ne tourne pas, et <b>Stop MoneyThistle</b> l'arrête. Une icône sur le bureau est
          proposée à l'installation, et dans les Paramètres.</li>
        <li><b>Quand je me connecte à cet ordinateur :</b> il démarre tout seul en arrière-plan chaque fois que vous vous connectez.</li>
        <li><b>Au démarrage de l'ordinateur, même si personne ne se connecte :</b> Windows le démarre chaque fois que l'ordinateur
          s'allume, donc un favori sur votre téléphone fonctionne toujours tant que l'ordinateur est allumé; vous ne le démarrez
          jamais vous-même. Ce choix demande une fois la permission d'administrateur Windows, alors faites-le dans un navigateur sur
          cet ordinateur. Pour l'arrêter, choisissez une des autres options (sans permission); MoneyThistle continue de tourner
          jusqu'à ce que vous l'arrêtiez ou redémarriez l'ordinateur. Sur Mac ou Linux, collez la commande affichée dans un terminal.</li>
        <li><b>⏻ Arrêter</b> (en haut de la page, administrateurs) : enregistre, fait sa sauvegarde et s'arrête. Personne ne peut
          l'ouvrir avant qu'il soit redémarré avec son icône (ou que l'ordinateur redémarre, s'il démarre avec l'ordinateur).</li>
        <li><b>Docker :</b> le conteneur démarre avec le serveur et le garde en marche; arrêtez-le avec <code>docker stop moneythistle</code>.</li>
      </ul>` },
    settings: { title: "Paramètres et mises à jour", body: `
      <ul>
        <li><b>Apparence :</b> clair ou sombre, couleur d'accent, style de date, et votre <b>langue</b> : anglais, français (Canada),
          espagnol (Amérique latine) ou portugais (Brésil). Les dates et montants suivent alors le style de cette langue. Les
          traductions ont été faites par une IA et n'ont pas encore été vérifiées par une personne de langue maternelle. Les noms que
          vous avez tapés (comptes, bénéficiaires, environnements) s'affichent toujours tels quels. Les catégories peuvent
          avoir un nom dans chaque langue (dans les détails de la catégorie, sous <i>Nom dans d'autres langues</i>); les
          catégories de départ les ont tous, et une catégorie sans nom dans une langue affiche son propre nom.</li>
        <li><b>Devises :</b> chaque compte a sa propre devise (dans ses détails) : les devises des Amériques et l'euro. Un transfert
          entre deux devises demande le montant réellement arrivé; aucun taux de change n'est cherché. Sous Apparence,
          <b>Devises</b> définit la principale (les totaux, le budget et le rapport fiscal y sont) et des taux approximatifs
          facultatifs pour les autres : la valeur nette et les rapports comptent les autres devises à ces taux, marqués
          approximatifs, et excluent une devise sans taux. Le rapport fiscal reste dans la devise principale.</li>
        <li><b>Autres appareils :</b> une copie qui tourne sur un ordinateur n'écoute que cet ordinateur, à moins que vous permettiez
          les autres appareils de votre réseau domestique. Les adresses pour l'ouvrir sont en bas de chaque page. Sur un portable,
          choisissez <b>Utiliser ce réseau comme domicile</b> pendant que vous êtes à la maison : MoneyThistle retient votre
          routeur (son adresse matérielle, pas le nom du réseau) et ne partage que là. Ailleurs (un café, une bibliothèque),
          il indique <i>Partage en pause, vous n'êtes pas sur votre réseau domestique</i> et n'écoute que le portable, puis
          partage de nouveau de lui-même à votre retour. Tailscale fonctionne partout. Si vous remplacez votre routeur, le
          partage reste en pause jusqu'à ce que vous confirmiez le nouveau comme domicile. Sans réseau domestique défini, le
          partage fonctionne sur n'importe quel réseau, comme avant. (Quelqu'un qui connaît l'adresse matérielle de votre
          routeur pourrait l'imiter exprès; ceci protège contre un partage par accident.)</li>
        <li><b>Mises à jour :</b> MoneyThistle demande à GitHub une fois par jour si une nouvelle version existe (seul
          son numéro de version est envoyé; désactivez-le sous Paramètres → Cet ordinateur). Sous Windows, <b>Mettre à jour
          maintenant</b> l'installe et redémarre, ou cochez <i>Installer les nouvelles versions tout seul</i>. Sous Unraid,
          le <i>update ready</i> de l'onglet Docker met le conteneur à jour; avec Docker Compose, faites pull puis relancez.
          Vos données restent.</li>
        <li><b>Où trouver les choses :</b> les fichiers de l'application, le dossier de données, les sauvegardes et le journal sont
          listés dans les Paramètres.</li>
        <li><b>Enregistrer :</b> une section avec des paramètres à changer a <b>Enregistrer</b> et <b>Annuler les changements</b> en haut et en bas, grisés tant que rien ne change
          (le nom de la section porte un point en attendant). Quitter avec des changements non enregistrés demande d'abord. Les boutons qui agissent tout de suite (Ajouter une personne, Sauvegarder maintenant, Envoyer un test) fonctionnent seuls.</li>
              <li><b>Thèmes :</b> Clair, Sombre, Comme cet appareil, <b>Contraste élevé</b> (noir sur blanc, des bordures partout, un
          contour de focus bien visible) et une paire <b>adaptée au daltonisme</b>, claire et sombre (bleu et orange au lieu de rouge et vert;
          symboles, mots et motifs restent les mêmes).</li>
      </ul>` },
    safety: { title: "Le garder en sécurité", body: `
      <p><b>N'exposez jamais MoneyThistle à l'Internet public</b> (pas de redirection de port, pas de mandataire inverse public).
      Utilisez-le sur votre réseau domestique ou par un RPV privé comme Tailscale. Il a une connexion, mais il n'est ni conçu ni
      testé pour résister aux attaques venant d'Internet, et personne ne peut garantir qu'une copie exposée publiquement est sûre.</p>
      <p>Utilisez un mot de passe fort pour chaque connexion, gardez des sauvegardes à plus d'un endroit et chiffrez celles qui
      quittent votre maison.</p>` },
  },
  faq: [
    { q: "MoneyThistle se connecte-t-il à ma banque?", a: `Non. Vous tapez les écritures, ou importez un fichier téléchargé de votre banque (OFX, QFX, QBO, CSV ou QIF). Rien ne va à une banque ni à personne d'autre.` },
    { q: "Pourquoi quelque chose n'apparaît pas dans le budget de ce mois?", a: `Vérifiez sa date : quelque chose inscrit pour un mois plus tard compte dans ce mois-là (le budget liste les éléments inscrits d'avance). Vérifiez aussi que sa catégorie est dans le budget et, pour les transferts, que ce sont des paiements (à une carte ou un prêt) et non des déplacements entre vos propres comptes.` },
    { q: "Quelle est la différence entre une facture et un transfert?", a: `Une facture est de l'argent qui part vers quelqu'un d'autre (orange −). Un transfert déplace de l'argent entre vos propres comptes (bleu ⇄); un transfert qui paie une carte de crédit ou un prêt compte comme dépense dans le budget par éléments prévus.` },
    { q: "Dois-je inscrire chaque achat par carte ou seulement le relevé?", a: `Les deux fonctionnent. Le solde du relevé est plus rapide : une écriture par mois. Inscrire les achats donne les dépenses par catégorie au fur et à mesure. Choisissez par carte dans ses Détails du compte; voir <a href="#/help/cards">Cartes de crédit</a>.` },
    { q: "Une opération s'est inscrite toute seule. Pourquoi?", a: `C'est un élément automatique de Factures et dépôts avec « l'inscrire pour moi » activé. Ceux-ci sont marqués ⟳ dans le registre. Désactivez-le sur l'élément si vous préférez l'inscrire vous-même.` },
    { q: "Comment corriger une erreur dans le registre?", a: `Cliquez l'écriture, choisissez <b>Modifier l'opération</b>, changez-la et choisissez <b>Enregistrer les changements</b>. Pour la retirer, utilisez la poubelle pendant la modification.` },
    { q: "Mon conjoint et moi pouvons-nous partager des comptes?", a: `Oui. Donnez à chaque personne sa propre connexion (Personnes), puis partagez un compte dans son environnement, ou faites-la membre du vôtre. Voir <a href="#/help/people">Personnes, environnements et partage</a>.` },
    { q: "Puis-je l'utiliser sur mon téléphone?", a: `Oui, dans le navigateur du téléphone, sur votre réseau domestique ou par Tailscale. L'Ajout rapide (le bouton +) est fait pour les téléphones. Voir <a href="#/help/quick">Ajout rapide</a>.` },
    { q: "Où sont gardées mes données?", a: `Dans le dossier de données indiqué sous Paramètres → Cet ordinateur : sur un ordinateur, votre propre dossier de données d'application; dans Docker ou Unraid, le dossier de données que vous avez associé. Les sauvegardes vont là où vous les avez configurées dans Paramètres → Sauvegardes.` },
    { q: "J'ai oublié le mot de passe de chiffrement des sauvegardes.", a: `Les sauvegardes chiffrées ne peuvent pas être ouvertes sans lui, c'est voulu. Votre fichier d'argent lui-même n'est pas touché : définissez un nouveau mot de passe dans Paramètres → Sauvegardes et faites une nouvelle sauvegarde tout de suite.` },
    { q: "Comment restaurer une sauvegarde?", a: `Paramètres → Sauvegardes → choisissez la sauvegarde → Restaurer. MoneyThistle fait d'abord une copie de sécurité de ce que vous avez.` },
    { q: "Restaurer une sauvegarde remet-il aussi l'ancienne version de MoneyThistle?", a: `Non : une restauration ramène vos données (comptes, écritures, reçus, personnes), jamais le programme. Le MoneyThistle que vous avez continue de tourner et lit les anciennes données. Une sauvegarde faite par un MoneyThistle <i>plus récent</i> que le vôtre est refusée jusqu'à ce que vous fassiez la mise à jour, pour que rien ne se perde ni ne se mélange.` },
    { q: "Est-il sécuritaire d'ouvrir MoneyThistle depuis Internet?", a: `Non : gardez-le sur votre réseau domestique ou Tailscale. Voir <a href="#/help/safety">Le garder en sécurité</a>.` },
    { q: "J'ai oublié mon mot de passe.", a: `Utilisez <i>Mot de passe oublié?</i> sur la page de connexion, demandez à un administrateur, ou voyez <a href="#/help/signin">Connexion et mots de passe oubliés</a> pour la façon de revenir qui fonctionne sans courriel.` },
    { q: "Puis-je apporter mon historique de Microsoft Money ou Quicken?", a: `Oui : chaque compte, catégorie et opération. Voir <a href="#/help/move-in">Emménager depuis un autre programme</a>.` },
    { q: "Comment revoir la visite?", a: `Choisissez <b>Faire la visite</b> en haut de cette page d'aide.` },
    { q: "Comment retirer les données d'exemple, ou recommencer?", a: `Tant que les données d'exemple sont utilisées, une barre
      en haut de chaque page propose <b>Recommencer à neuf avec mon propre argent</b> (dès que vous avez ajouté ou changé quelque chose, le nom de l'environnement est aussi demandé). Plus tard, un propriétaire peut remettre un
      environnement à neuf sous Paramètres → Vos données (en tapant son nom pour confirmer) : les comptes, écritures, la
      planification, le budget et les reçus partent; les personnes, connexions, paramètres de sauvegarde et autres environnements
      restent, et une copie de ce qui s'y trouvait est gardée dans le dossier de données de MoneyThistle.` },
    { q: "Comment garder à jour la valeur d'un placement?", a: `MoneyThistle ne cherche pas les valeurs. Ouvrez le compte et choisissez
      <b>Mettre la valeur à jour</b>, puis tapez ce qu'il vaut à une date d'après son relevé ou son site : cette valeur elle-même est
      enregistrée pour cette date (un instantané), laissée hors des budgets et des rapports de dépenses. Enregistrer à nouveau la même date la
      remplace. Le compte vaut sa dernière valeur datée, quel que soit l'ordre de saisie : une valeur oubliée du mois dernier peut donc être
      ajoutée plus tard sans rien dérégler ; le registre montre de combien chaque valeur a changé les choses, calculé à l'affichage. Une valeur est pour aujourd'hui ou avant. Les comptes de placement et de
      retraite le rappellent chaque mois (à côté des relevés de carte); désactivez-le, ou activez-le pour un bien comme une maison, dans les détails du compte.` },
    { q: "Pourquoi ne puis-je pas taper un signe moins dans un montant?", a: `Les montants sont des valeurs : tapez seulement le
      chiffre (un chiffre collé perd ses signes et symboles). Le sens vient de ce que vous choisissez : Retrait ou Dépôt, une facture ou un
      dépôt, le sens d'un transfert. Pour un relevé de carte qui affiche un crédit (un retour plus grand que ce que vous devez), cochez
      <b>En ma faveur</b> : la carte se trouve alors exactement à ce crédit. L'import d'un fichier bancaire est différent : les signes du
      fichier sont lus comme la banque les a écrits.` },
    { q: "Dans quel fuseau horaire sont les heures?", a: `Les heures (sauvegardes, historique des modifications, moment d'un ajout)
      sont gardées en UTC et affichées dans votre propre fuseau, avec son nom. Choisissez le vôtre dans Réglages → Langue, argent et dates ;
      il part de celui choisi pour tout le monde ici (un administrateur peut le régler), sinon celui de ce MoneyThistle. Les dates ne sont pas
      des heures : ce qui est dû aujourd'hui, le mois du budget et les écritures automatiques suivent l'horloge de ce MoneyThistle, la même pour tous.` },
    { q: "Comment montrer ma maison (ou ma voiture) avec son hypothèque (ou son prêt)?", a: `Créez un compte de type <b>Asset</b> (bien) :
      son formulaire demande <i>Quel genre de bien?</i> (propriété, véhicule, autre bien physique, financier ou intangible) et sa
      <i>Valeur actuelle</i>. Un bien physique garde une page de référence (une annonce, par exemple) au lieu d'une banque; les valeurs
      se tapent avec <b>Mettre à jour la valeur</b>. Puis liez-le : un nouveau bien demande <i>Y a-t-il un prêt associé à ce bien?</i>
      (un que vous avez, ou créé juste après), et le formulaire d'un prêt ou d'une marge de crédit demande <i>Y a-t-il un bien
      rattaché?</i> (aucun, un que vous avez, ou un nouveau créé avec lui). Plusieurs prêts peuvent être sur un bien (une hypothèque
      et une marge sur valeur domiciliaire, un refinancement); un prêt est sur un bien au plus. Le bien montre alors ce qui est dû
      dessus et sa <b>valeur nette</b> (sa valeur moins cela) dans les listes de comptes. Rattachez ou détachez plus tard depuis les
      paramètres de l'un ou l'autre : détacher retire seulement le lien. Les liens ne changent aucun total : la valeur nette globale
      reste la même. Un prêt et son bien sont dans le même environnement, et la valeur nette s'affiche seulement dans la même devise.` },
    { q: "J'ai vendu ma voiture (ou je l'ai donnée en reprise) : comment l'enregistrer?", a: `Ouvrez son compte et choisissez <b>Le vendre…</b>. Entrez la date et le prix, puis
      dites où est allé l'argent : dans un compte, sur un prêt ou une marge de crédit, ou pour ce que vous achetez. Les montants doivent totaliser le prix. La valeur de la voiture
      passe au prix de vente, puis à zéro, son compte se ferme, et la différence n'est pas comptée comme dépense. Cochez <b>J'achète quelque chose avec</b> pour ajouter le
      nouveau bien et son prêt en même temps, avec ce que vous devez encore sur l'ancien prêt si vous le voulez. Un prêt qui n'est pas remboursé reste ouvert. Pour voir ou corriger
      la vente plus tard, choisissez <b>Ouvrir la vente</b> dans le compte de la voiture ou sur une opération créée par la vente. Vous pouvez aussi la supprimer là :
      tout ce que la vente a fait est annulé, sauf si un compte qu'elle a créé a servi depuis.` },
    { q: "J'achète quelque chose avec un prêt : MoneyThistle peut-il calculer le prêt?", a: `Oui. Dans le formulaire d'un nouveau prêt, choisissez
      <b>Créer un nouveau bien maintenant…</b>, puis sous <i>Ce qu'il a coûté</i>, <b>Un seul prix total</b> (le bien vaut tout ce montant) ou <b>Le prix, et chaque
      frais</b> (le bien vaut son prix; chaque frais s'ajoute au prêt seulement et compte comme dépense dans sa catégorie). Ajoutez un acompte, et ce
      que vous devez encore sur un ancien prêt ou une marge de crédit si le nouveau prêt le reprend : l'ancien se ferme à zéro et le montant a sa propre ligne dans le nouveau. Le
      formulaire montre, ligne par ligne, ce que le nouveau prêt doit au départ, avant d'enregistrer.` },
    { q: "À partir de quand un prêt compte-t-il?", a: `À partir de la <b>Date de début</b> de son formulaire : le prêt compte dans les soldes, la valeur nette et la valeur nette du bien à partir de ce jour, qui peut être le jour où vous l'avez contracté, aujourd'hui, ou une date de signature encore à venir.` },
    { q: "Puis-je voir l'effet d'un paiement supplémentaire sur mon prêt?", a: `Oui. Ouvrez le compte du prêt et choisissez <b>Et si…</b> sur sa carte Prêt, ou ouvrez
      l'<b>Explorateur de paiements supplémentaires</b> dans Outils. Essayez un paiement supplémentaire sur le capital une fois, un supplément à chaque
      paiement, un supplément répété (chaque année, par exemple), ou des paiements deux fois par mois ou aux deux semaines au lieu de mensuels. Vous voyez quand le prêt serait
      remboursé et les intérêts qu'il coûterait, à côté de la situation actuelle. Rien n'est enregistré; demandez à votre prêteur
      avant de changer votre façon de payer. Pour calculer un prêt que vous n'avez pas encore, comme le prix d'auto qu'un
      paiement mensuel permet, utilisez la <b>Calculatrice de prêt</b> des Outils (ou celle sous la liste des comptes de la page Comptes);
      <b>Créer ce prêt…</b> en démarre un nouveau.` },
    { q: "C'est quoi, la tasse de café?", a: `MoneyThistle est gratuit. La petite tasse en haut et la ligne au bas de la page mènent à la
      page Buy Me a Coffee de son auteur, pour qui veut contribuer; rien n'est jamais attendu, et rien n'y est envoyé à moins
      que vous cliquiez. Pour les masquer pour vous, décochez-les dans Paramètres → Apparence → Tasse de café; un
      administrateur peut aussi les masquer pour tout le monde.` },
    { q: "Où changer le compte qui paie une carte de crédit?", a: `À l'un ou l'autre endroit : les <b>Détails du compte</b> de la carte
      (Payer à partir de), ou son paiement dans <b>Factures et dépôts</b> (ouvrez-le et changez le compte, le montant ou la date).
      Chacun suit l'autre. Un paiement laissé derrière quand une carte ou un compte a changé d'environnement est repris par la
      carte la prochaine fois que ses détails sont enregistrés : il n'y en a jamais deux.` },
  ],
  terms: [
    { term: "Compte", def: "Un endroit où de l'argent est gardé ou dû : chèques, épargne, carte de crédit, prêt, placement." },
    { term: "Registre", def: "La liste des écritures d'un compte avec son solde courant, comme un carnet de chèques." },
    { term: "Opération (écriture)", def: "Une ligne dans un registre : de l'argent qui entre ou sort à une date." },
    { term: "Bénéficiaire", def: "À qui vous avez payé ou qui vous a payé." },
    { term: "Catégorie", def: "À quoi a servi l'argent (Épicerie, Loyer) ou d'où il vient (Salaires). Les catégories principales peuvent avoir des sous-catégories." },
    { term: "Lié aux impôts", def: "Une catégorie dont les écritures vont dans le rapport fiscal de fin d'année. À définir sous Catégories." },
    { term: "Transfert (déplacer)", def: "De l'argent qui passe entre deux de vos propres comptes : une écriture dans chaque registre, gardées ensemble." },
    { term: "Ventilé", def: "Un paiement fait de parties dans différentes catégories ou comptes, comme un paiement de prêt (capital, intérêts, entiercement) ou un talon de paie." },
    { term: "Compensé (C)", def: "Votre banque a traité l'écriture." },
    { term: "Rapproché (R)", def: "L'écriture a été comparée à un relevé avec Concilier le compte." },
    { term: "Élément prévu", def: "Une facture, un dépôt, un transfert ou un paiement dans Factures et dépôts qui se répète." },
    { term: "Automatique ⟳", def: "Un élément prévu qui se fait tout seul; avec « l'inscrire pour moi », MoneyThistle l'inscrit à sa date." },
    { term: "Solde du relevé", def: "Ce que le relevé d'une carte dit que vous devez à sa date de fermeture." },
    { term: "Jour de fermeture / d'échéance", def: "Le jour où le relevé d'une carte ferme, et le jour où son paiement est dû. 31 veut dire le dernier jour du mois." },
    { term: "Salaire brut", def: "La paie avant impôts et retenues." },
    { term: "Salaire net", def: "Ce qui arrive dans votre compte après impôts et retenues." },
    { term: "Retenue avant impôts", def: "Prise sur la paie avant l'impôt sur le revenu, comme un 401(k), un HSA par la paie ou une assurance maladie. Elle réduit le salaire imposable (W-2 case 1)." },
    { term: "HSA", def: "Compte d'épargne-santé (États-Unis) : de l'argent pour les frais médicaux avec des avantages fiscaux, jusqu'à un plafond annuel pour tous vos HSA." },
    { term: "Environnement", def: "Un ensemble de comptes distinct (Personnel, Entreprise…) que seuls ses membres voient." },
    { term: "Compte partagé", def: "Un compte affiché aussi dans un autre environnement : un registre et un solde vus des deux côtés." },
    { term: "Valeur nette", def: "Tout ce que vous avez moins tout ce que vous devez." },
    { term: "Prévision", def: "Les soldes projetés à partir d'aujourd'hui selon votre calendrier (Rapports → Prévisions)." },
    { term: "WebDAV", def: "Une façon standard de stocker des fichiers sur un serveur; Nextcloud le parle. Sert aux sauvegardes." },
    { term: "Tailscale", def: "Un réseau privé entre vos propres appareils, pour qu'un téléphone loin de la maison joigne MoneyThistle sans l'exposer à Internet." },
  ],
});
