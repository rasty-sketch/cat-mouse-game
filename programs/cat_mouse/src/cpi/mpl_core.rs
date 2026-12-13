use anchor_lang::{
    prelude::*,
    solana_program::{
        instruction::{AccountMeta, Instruction},
        program::{invoke, invoke_signed},
    },
};

use crate::{constants::MPL_CORE_PROGRAM_ID, errors::CatMouseError};

const CREATE_V1_DISCRIMINATOR: u8 = 0;
const CREATE_COLLECTION_V1_DISCRIMINATOR: u8 = 1;
const DATA_STATE_ACCOUNT: u8 = 0;

const MPL_KEY_ASSET_V1: u8 = 1;
const MPL_UPDATE_AUTH_COLLECTION: u8 = 2;

#[derive(AnchorSerialize)]
struct CreateCollectionV1Payload<'a> {
    discriminator: u8,
    name: &'a str,
    uri: &'a str,
    plugins: Option<Vec<u8>>,
}

#[derive(AnchorSerialize)]
struct CreateV1Payload<'a> {
    discriminator: u8,
    data_state: u8,
    name: &'a str,
    uri: &'a str,
    plugins: Option<Vec<u8>>,
}

/// Initializes a genuine Metaplex Core (`mpl-core`) Collection V1 account with `update_authority`
/// set to our `GlobalConfig` PDA so only this program can mint official game outfits into it.
pub fn create_outfit_collection<'info>(
    mpl_core_program: &AccountInfo<'info>,
    collection: &AccountInfo<'info>,
    update_authority_config_pda: &AccountInfo<'info>,
    payer: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    name: &str,
    uri: &str,
) -> Result<()> {
    require_keys_eq!(
        mpl_core_program.key(),
        MPL_CORE_PROGRAM_ID,
        CatMouseError::InvalidMplCoreProgram
    );

    let data = borsh::to_vec(&CreateCollectionV1Payload {
        discriminator: CREATE_COLLECTION_V1_DISCRIMINATOR,
        name,
        uri,
        plugins: None,
    })?;

    let ix = Instruction {
        program_id: MPL_CORE_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(collection.key(), true),
            AccountMeta::new_readonly(update_authority_config_pda.key(), false),
            AccountMeta::new(payer.key(), true),
            AccountMeta::new_readonly(system_program.key(), false),
        ],
        data,
    };

    invoke(
        &ix,
        &[
            collection.clone(),
            update_authority_config_pda.clone(),
            payer.clone(),
            system_program.clone(),
        ],
    )?;

    Ok(())
}

/// Mints a genuine single-account Metaplex Core (`mpl-core`) Asset V1 into the official
/// Cat & Mouse collection, owned directly by `owner` (`UC-02`).
#[allow(clippy::too_many_arguments)]
pub fn mint_collection_outfit_asset<'info>(
    mpl_core_program: &AccountInfo<'info>,
    asset: &AccountInfo<'info>,
    collection: &AccountInfo<'info>,
    config_authority_pda: &AccountInfo<'info>,
    payer: &AccountInfo<'info>,
    owner: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    config_signer_seeds: &[&[u8]],
    name: &str,
    uri: &str,
) -> Result<()> {
    require_keys_eq!(
        mpl_core_program.key(),
        MPL_CORE_PROGRAM_ID,
        CatMouseError::InvalidMplCoreProgram
    );

    let data = borsh::to_vec(&CreateV1Payload {
        discriminator: CREATE_V1_DISCRIMINATOR,
        data_state: DATA_STATE_ACCOUNT,
        name,
        uri,
        plugins: None,
    })?;

    // Per Metaplex Core's Kinobi ABI, optional accounts (`update_authority`, `log_wrapper`)
    // pass `MPL_CORE_PROGRAM_ID` as a readonly sentinel when `None`.
    let ix = Instruction {
        program_id: MPL_CORE_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(asset.key(), true),
            AccountMeta::new(collection.key(), false),
            AccountMeta::new_readonly(config_authority_pda.key(), true),
            AccountMeta::new(payer.key(), true),
            AccountMeta::new_readonly(owner.key(), false),
            AccountMeta::new_readonly(MPL_CORE_PROGRAM_ID, false), // update_authority = None (inherited from collection)
            AccountMeta::new_readonly(system_program.key(), false),
            AccountMeta::new_readonly(MPL_CORE_PROGRAM_ID, false), // log_wrapper = None
        ],
        data,
    };

    invoke_signed(
        &ix,
        &[
            asset.clone(),
            collection.clone(),
            config_authority_pda.clone(),
            payer.clone(),
            owner.clone(),
            mpl_core_program.clone(),
            system_program.clone(),
        ],
        &[config_signer_seeds],
    )?;

    Ok(())
}

/// Verifies on-chain that `asset_info` is a live `mpl-core` `AssetV1` owned by `expected_owner`,
/// belonging to `expected_collection`, and matching `expected_name` (preventing style spoofing).
pub fn verify_player_owns_collection_outfit(
    asset_info: &AccountInfo,
    expected_owner: Pubkey,
    expected_collection: Pubkey,
    expected_name: &str,
) -> Result<()> {
    require_keys_eq!(
        *asset_info.owner,
        MPL_CORE_PROGRAM_ID,
        CatMouseError::InvalidOutfitOwnership
    );

    let data = asset_info.try_borrow_data()?;
    // Layout of `BaseAssetV1`:
    // byte [0]:       Key::AssetV1 (1)
    // bytes [1..33]:  owner Pubkey (32 bytes)
    // byte [33]:      UpdateAuthority::Collection (2)
    // bytes [34..66]: collection Pubkey (32 bytes)
    // bytes [66..70]: name u32 LE byte length
    // bytes [70..]:   name UTF-8 bytes
    require!(data.len() >= 70, CatMouseError::InvalidOutfitOwnership);
    require!(data[0] == MPL_KEY_ASSET_V1, CatMouseError::InvalidOutfitOwnership);

    let owner = Pubkey::new_from_array(
        data[1..33]
            .try_into()
            .map_err(|_| error!(CatMouseError::InvalidOutfitOwnership))?,
    );
    require_keys_eq!(owner, expected_owner, CatMouseError::InvalidOutfitOwnership);

    require!(
        data[33] == MPL_UPDATE_AUTH_COLLECTION,
        CatMouseError::InvalidOutfitOwnership
    );
    let collection = Pubkey::new_from_array(
        data[34..66]
            .try_into()
            .map_err(|_| error!(CatMouseError::InvalidOutfitOwnership))?,
    );
    require_keys_eq!(
        collection,
        expected_collection,
        CatMouseError::InvalidOutfitOwnership
    );

    let name_len = u32::from_le_bytes(
        data[66..70]
            .try_into()
            .map_err(|_| error!(CatMouseError::InvalidOutfitOwnership))?,
    ) as usize;
    let name_end = 70usize
        .checked_add(name_len)
        .ok_or_else(|| error!(CatMouseError::InvalidOutfitOwnership))?;
    require!(data.len() >= name_end, CatMouseError::InvalidOutfitOwnership);
    require!(
        &data[70..name_end] == expected_name.as_bytes(),
        CatMouseError::InvalidOutfitOwnership
    );

    Ok(())
}
